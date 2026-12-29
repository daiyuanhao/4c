use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use cccc_contracts::companion::PairingExchangeRequest;
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, redirect};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::time::Instant;
use url::Url;

use crate::ClientError;
use crate::credentials::Credential;
use crate::relay::Relay;
use crate::sse::{Decoder, Frame};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// With a remote address or relay to fall back on, an unreachable LAN IP is given up fast.
const LAN_CONNECT_TIMEOUT: Duration = Duration::from_millis(1200);
/// With a relay to fall back on, an address that does not answer is given up sooner.
const QUICK_CONNECT_TIMEOUT: Duration = Duration::from_millis(2500);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// The Host sends a keep-alive every 15 seconds.
const STREAM_SILENCE: Duration = Duration::from_secs(45);
/// How often a fallback connection checks whether a higher-priority route is back.
const DIRECT_CHECK: Duration = Duration::from_secs(5);

/// Connection pools shared by every Host.
#[derive(Clone)]
pub(crate) struct Http {
    calls: Client,
    streams: Client,
    quick_calls: Client,
    quick_streams: Client,
    lan_calls: Client,
    lan_streams: Client,
}

impl Http {
    pub fn new() -> Result<Self, ClientError> {
        // Following a redirect would hand the device credential to another address.
        let builder = || {
            Client::builder()
                .connect_timeout(CONNECT_TIMEOUT)
                .redirect(redirect::Policy::none())
        };
        // A pooled connection from the last network would hang instead of failing.
        let quick =
            |timeout: Duration| builder().connect_timeout(timeout).pool_max_idle_per_host(0);
        let build = |builder: reqwest::ClientBuilder| {
            builder
                .build()
                .map_err(|error| ClientError::unavailable(describe(&error)))
        };
        Ok(Self {
            calls: build(builder().timeout(REQUEST_TIMEOUT))?,
            streams: build(builder().read_timeout(STREAM_SILENCE))?,
            quick_calls: build(quick(QUICK_CONNECT_TIMEOUT).timeout(REQUEST_TIMEOUT))?,
            quick_streams: build(quick(QUICK_CONNECT_TIMEOUT).read_timeout(STREAM_SILENCE))?,
            lan_calls: build(quick(LAN_CONNECT_TIMEOUT).timeout(REQUEST_TIMEOUT))?,
            lan_streams: build(quick(LAN_CONNECT_TIMEOUT).read_timeout(STREAM_SILENCE))?,
        })
    }
}

/// How a request reaches the Host, ordered from most local to most indirect.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Via {
    Lan,
    Direct,
    Relay,
}

/// The way that worked last, which the next request tries first.
pub(crate) struct Route(Mutex<(Via, Option<Instant>)>);

impl Route {
    pub fn new(via: Via) -> Self {
        Self(Mutex::new((via, None)))
    }

    pub fn via(&self) -> Via {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).0
    }

    fn switch(&self, via: Via) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).0 = via;
    }

    /// Whether it is time to probe a higher-priority route again; `true` once per period.
    fn check_better(&self, best: Via) -> bool {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let due = state.0 != best && state.1.is_none_or(|at| at <= Instant::now());
        if due {
            state.1 = Some(Instant::now() + DIRECT_CHECK);
        }
        due
    }
}

/// Seconds to add to this device's clock to match the Host's.
pub(crate) type ClockOffset = Arc<AtomicI64>;

/// The ways to one Host, before any device credential is involved.
#[derive(Clone)]
pub(crate) struct Link {
    pub http: Http,
    pub host_id: String,
    pub lan: Option<Url>,
    pub direct: Option<Url>,
    pub relay: Option<Relay>,
}

/// One Host as this device sees it.
#[derive(Clone)]
pub(crate) struct HostApi {
    pub link: Link,
    pub device_id: String,
    pub credential: Arc<Credential>,
    pub clock: ClockOffset,
    pub route: Arc<Route>,
}

#[derive(Deserialize)]
pub(crate) struct Identity {
    pub host_id: String,
    server_time: i64,
    #[serde(default)]
    pub lan_url: Option<String>,
    #[serde(default)]
    pub relay_url: Option<String>,
    #[serde(default)]
    pub host_e2ee_public_key: Option<String>,
}

/// What the Host answered, whichever way it came. `body` is null unless it is JSON.
pub(crate) struct Answer {
    pub status: StatusCode,
    pub body: Value,
}

type Headers = Vec<(&'static str, String)>;

impl Link {
    pub(crate) fn available_ways(&self) -> Vec<Via> {
        let mut ways = Vec::new();
        if self
            .lan
            .as_ref()
            .is_some_and(|lan| self.direct.as_ref() != Some(lan))
        {
            ways.push(Via::Lan);
        }
        if self.direct.is_some() {
            ways.push(Via::Direct);
        }
        if self.relay.is_some() {
            ways.push(Via::Relay);
        }
        ways
    }

    pub(crate) fn best_via(&self) -> Option<Via> {
        self.available_ways().into_iter().next()
    }

    pub(crate) fn has_fallback(&self, via: Via) -> bool {
        self.available_ways().into_iter().any(|other| other != via)
    }

    fn url_for(&self, via: Via) -> Result<&Url, ClientError> {
        match via {
            Via::Lan => self
                .lan
                .as_ref()
                .ok_or_else(|| ClientError::unavailable("no LAN address for this Host")),
            Via::Direct => self
                .direct
                .as_ref()
                .ok_or_else(|| ClientError::unavailable("no address for this Host")),
            Via::Relay => Err(ClientError::unavailable("relay has no direct URL")),
        }
    }

    fn relay(&self) -> Result<&Relay, ClientError> {
        self.relay
            .as_ref()
            .ok_or_else(|| ClientError::unavailable("no relay for this Host"))
    }

    fn http_request(
        &self,
        via: Via,
        client: &Client,
        method: &Method,
        target: &str,
        headers: Headers,
    ) -> Result<RequestBuilder, ClientError> {
        let url = self
            .url_for(via)?
            .join(target)
            .map_err(|_| ClientError::invalid("invalid Host address"))?;
        Ok(headers
            .into_iter()
            .fold(client.request(method.clone(), url), |request, header| {
                request.header(header.0, header.1)
            }))
    }

    async fn send(
        &self,
        via: Via,
        method: &Method,
        target: &str,
        headers: Headers,
        body: Option<&Value>,
    ) -> Result<Answer, ClientError> {
        match via {
            Via::Lan | Via::Direct => {
                let client = match via {
                    Via::Lan if self.has_fallback(Via::Lan) => &self.http.lan_calls,
                    Via::Direct if self.relay.is_some() => &self.http.quick_calls,
                    _ => &self.http.calls,
                };
                let mut request = self.http_request(via, client, method, target, headers)?;
                if let Some(body) = body {
                    request = request.json(body);
                }
                Ok(read(send(request).await?).await)
            }
            Via::Relay => {
                self.relay()?
                    .call(
                        &self.http.calls,
                        &self.host_id,
                        method,
                        target,
                        headers,
                        body,
                    )
                    .await
            }
        }
    }

    pub async fn identity(&self, via: Via) -> Result<Identity, ClientError> {
        let target = target(&["host", "identity"], &[])?;
        let answer = self.send(via, &Method::GET, &target, Vec::new(), None);
        let timeout = match via {
            Via::Lan if self.has_fallback(Via::Lan) => Some(LAN_CONNECT_TIMEOUT),
            Via::Direct if self.relay.is_some() => Some(QUICK_CONNECT_TIMEOUT),
            _ => None,
        };
        let answer = if let Some(limit) = timeout {
            tokio::time::timeout(limit, answer)
                .await
                .unwrap_or_else(|_| Err(ClientError::unavailable("timed out")))
        } else {
            answer.await
        };
        // Whatever goes wrong here, a refusal included, proves nothing.
        answer
            .and_then(decode)
            .map_err(|_| ClientError::unavailable("the Host could not be identified"))
    }

    /// The code works once, so the best reachable way is chosen before it is used.
    pub async fn exchange_pairing<T: DeserializeOwned>(
        &self,
        request: &PairingExchangeRequest,
    ) -> Result<(Via, T), ClientError> {
        let ways = self.available_ways();
        let via = if ways.len() <= 1 {
            ways.into_iter()
                .next()
                .ok_or_else(|| ClientError::unavailable("no address for this Host"))?
        } else {
            let mut chosen = *ways.last().unwrap_or(&Via::Direct);
            for candidate in ways {
                if candidate == Via::Relay || self.is_reachable(candidate).await {
                    chosen = candidate;
                    break;
                }
            }
            chosen
        };
        let target = target(&["devices", "pairing", "exchange"], &[])?;
        let body = serde_json::to_value(request)?;
        let answer = self
            .send(via, &Method::POST, &target, Vec::new(), Some(&body))
            .await?;
        Ok((via, decode(answer)?))
    }

    /// Whether this very Host answers on `via`.
    pub(crate) async fn is_reachable(&self, via: Via) -> bool {
        let has_route = match via {
            Via::Lan => self.lan.is_some(),
            Via::Direct => self.direct.is_some(),
            Via::Relay => self.relay.is_some(),
        };
        has_route
            && self
                .identity(via)
                .await
                .is_ok_and(|identity| identity.host_id == self.host_id)
    }
}

impl HostApi {
    pub async fn get<T: DeserializeOwned>(
        &self,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> Result<T, ClientError> {
        self.call(Method::GET, &target(path, query)?, None).await
    }

    pub async fn post<T: DeserializeOwned>(
        &self,
        path: &[&str],
        body: &Value,
    ) -> Result<T, ClientError> {
        self.call(Method::POST, &target(path, &[])?, Some(body))
            .await
    }

    pub async fn delete(&self, path: &[&str]) -> Result<Value, ClientError> {
        self.call(Method::DELETE, &target(path, &[])?, None).await
    }

    /// The usable ways, trying the last one that worked first. Whenever a
    /// higher-priority route exists (e.g. LAN while on a remote tunnel, or
    /// LAN/Direct while on Relay), it is probed in the background without
    /// delaying the foreground request.
    fn ways(&self) -> Vec<Via> {
        let mut ways = self.link.available_ways();
        if ways.len() >= 2 {
            let best = ways[0];
            let current = self.route.via();
            if let Some(pos) = ways.iter().position(|&via| via == current)
                && pos > 0
            {
                let better: Vec<Via> = ways[..pos].to_vec();
                ways.remove(pos);
                ways.insert(0, current);
                self.spawn_better_probe(best, better);
            }
        }
        ways
    }

    /// Spawns a non-blocking background probe for higher-priority routes when due.
    pub(crate) fn probe_better_route(&self) {
        let ways = self.link.available_ways();
        if ways.len() < 2 {
            return;
        }
        let best = ways[0];
        let current = self.route.via();
        if let Some(pos) = ways.iter().position(|&via| via == current)
            && pos > 0
        {
            self.spawn_better_probe(best, ways[..pos].to_vec());
        }
    }

    fn spawn_better_probe(&self, best: Via, better: Vec<Via>) {
        if !self.route.check_better(best) {
            return;
        }
        let (link, route) = (self.link.clone(), self.route.clone());
        tokio::spawn(async move {
            for candidate in better {
                if link.is_reachable(candidate).await {
                    route.switch(candidate);
                    return;
                }
            }
        });
    }

    /// Tries each way until the Host answers. Every request may be repeated: writes
    /// carry a key or say the same thing twice.
    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        target: &str,
        body: Option<&Value>,
    ) -> Result<T, ClientError> {
        let mut failed = ClientError::unavailable("no address for this Host");
        for (tried, via) in self.ways().into_iter().enumerate() {
            match self.verified(via, &method, target, body).await {
                Err(error) if unreached(&error) => failed = error,
                answered => {
                    // Only a real change: the direct address may have been found meanwhile.
                    if tried > 0 {
                        self.route.switch(via);
                    }
                    return answered;
                }
            }
        }
        Err(failed)
    }

    /// `Revoked` clears local data, so a refused signature first has to prove that
    /// this is the paired Host and that the clocks agree.
    async fn verified<T: DeserializeOwned>(
        &self,
        via: Via,
        method: &Method,
        target: &str,
        body: Option<&Value>,
    ) -> Result<T, ClientError> {
        let attempt = async || {
            let headers = self.signature(method, target);
            decode(self.link.send(via, method, target, headers, body).await?)
        };
        match attempt().await {
            Err(ClientError::Revoked) => {}
            answered => return answered,
        }
        self.match_clock(via).await?;
        // The Host refused before doing anything, so repeating a write is safe.
        attempt().await
    }

    async fn match_clock(&self, via: Via) -> Result<(), ClientError> {
        let identity = self.link.identity(via).await?;
        if identity.host_id != self.link.host_id {
            return Err(ClientError::HostMismatch);
        }
        let offset = identity.server_time - chrono::Utc::now().timestamp();
        self.clock.store(offset, Ordering::Relaxed);
        Ok(())
    }

    fn signature(&self, method: &Method, target: &str) -> Headers {
        let timestamp = chrono::Utc::now().timestamp() + self.clock.load(Ordering::Relaxed);
        let signature = self
            .credential
            .sign_request(method.as_str(), target, timestamp);
        vec![
            ("x-cccc-device-id", self.device_id.clone()),
            ("x-cccc-device-timestamp", timestamp.to_string()),
            ("x-cccc-device-signature", signature),
        ]
    }

    pub async fn events(&self) -> Result<EventStream, ClientError> {
        let mut failed = ClientError::unavailable("no address for this Host");
        for (tried, via) in self.ways().into_iter().enumerate() {
            let opened = match via {
                Via::Lan | Via::Direct => self.direct_events(via).await,
                Via::Relay => {
                    let relay = self.link.relay()?;
                    relay
                        .events(&self.link.http.streams, &self.link.host_id)
                        .await
                }
            };
            match opened {
                Ok(response) => {
                    if tried > 0 {
                        self.route.switch(via);
                    }
                    return Ok(EventStream {
                        response,
                        decoder: Decoder::default(),
                        via,
                    });
                }
                Err(error) if unreached(&error) => failed = error,
                Err(error) => return Err(error),
            }
        }
        Err(failed)
    }

    async fn direct_events(&self, via: Via) -> Result<Response, ClientError> {
        let target = target(&["events", "stream"], &[])?;
        let http = &self.link.http;
        let client = match via {
            Via::Lan if self.link.has_fallback(Via::Lan) => &http.lan_streams,
            Via::Direct if self.link.relay.is_some() => &http.quick_streams,
            _ => &http.streams,
        };
        let open = async || {
            let headers = self.signature(&Method::GET, &target);
            let request = self
                .link
                .http_request(via, client, &Method::GET, &target, headers)?;
            let response = send(request).await?;
            if response.status() == StatusCode::OK {
                Ok(response)
            } else {
                Err(refusal(&read(response).await))
            }
        };
        match open().await {
            Err(ClientError::Revoked) => {}
            answered => return answered,
        }
        self.match_clock(via).await?;
        open().await
    }
}

/// Nothing was heard from the paired Host this way; another way may still work.
pub(crate) fn unreached(error: &ClientError) -> bool {
    matches!(
        error,
        ClientError::Unavailable { .. } | ClientError::HostMismatch
    )
}

pub(crate) struct EventStream {
    response: Response,
    decoder: Decoder,
    pub via: Via,
}

impl EventStream {
    /// Waits for more data. An empty list is a keep-alive.
    pub async fn next(&mut self) -> Result<Vec<Frame>, ClientError> {
        let bytes = self
            .response
            .chunk()
            .await
            .map_err(|error| ClientError::unavailable(describe(&error)))?
            .ok_or_else(|| ClientError::unavailable("event stream closed"))?;
        self.decoder
            .push(&bytes)
            .ok_or_else(|| ClientError::unavailable("event stream frame is too large"))
    }
}

/// Accepts only a plain origin: the Host verifies signatures over the path it
/// receives, so a proxy that adds a prefix cannot work.
///
/// Tolerates CCCC's own `/ui` (and `/ui/...`) browser entry suffix by stripping
/// it back to the plain origin so users pasting a browser/Reach URL can pair.
pub(crate) fn parse_base_url(raw: &str) -> Result<Url, ClientError> {
    let mut url =
        Url::parse(raw.trim()).map_err(|_| ClientError::invalid("invalid Host address"))?;
    let base_ok = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none();
    let path_lower = url.path().to_ascii_lowercase();
    let plain = base_ok && url.path() == "/" && url.query().is_none() && url.fragment().is_none();
    let ui_entry = base_ok && (path_lower == "/ui" || path_lower.starts_with("/ui/"));
    if plain {
        Ok(url)
    } else if ui_entry {
        url.set_path("/");
        url.set_query(None);
        url.set_fragment(None);
        Ok(url)
    } else {
        Err(ClientError::invalid(
            "the Host address must look like https://computer:8848",
        ))
    }
}

/// Accepts only a plain local-network origin (RFC1918 IPv4, link-local, IPv6 ULA,
/// or `.local` mDNS hostname). Rejects loopback and public hosts so an advertised
/// `lan_url` can never point at the device itself or a public phishing server.
pub(crate) fn parse_lan_url(raw: &str) -> Result<Url, ClientError> {
    let url = parse_base_url(raw)?;
    let local_net = match url.host() {
        Some(url::Host::Ipv4(ip)) => {
            !ip.is_loopback() && !ip.is_unspecified() && (ip.is_private() || ip.is_link_local())
        }
        Some(url::Host::Ipv6(ip)) => {
            !ip.is_loopback()
                && !ip.is_unspecified()
                && (ip.is_unique_local() || ip.is_unicast_link_local())
        }
        Some(url::Host::Domain(name)) => {
            let lower = name.trim_end_matches('.').to_ascii_lowercase();
            lower.ends_with(".local") && lower.len() > ".local".len()
        }
        None => false,
    };
    if local_net {
        Ok(url)
    } else {
        Err(ClientError::invalid(
            "the LAN address must be a private local-network origin",
        ))
    }
}

/// The path and query of an API call, as they are signed and sent.
fn target(path: &[&str], query: &[(&str, &str)]) -> Result<String, ClientError> {
    let invalid = || ClientError::invalid("invalid path");
    let mut url = Url::parse("http://host/").map_err(|_| invalid())?;
    url.path_segments_mut()
        .map_err(|()| invalid())?
        .clear()
        .extend(["api", "v1"])
        .extend(path);
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    Ok(match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_owned(),
    })
}

pub(crate) async fn send(request: RequestBuilder) -> Result<Response, ClientError> {
    request
        .send()
        .await
        .map_err(|error| ClientError::unavailable(describe(&error)))
}

async fn read(response: Response) -> Answer {
    Answer {
        status: response.status(),
        body: response.json().await.unwrap_or_default(),
    }
}

/// Only the Host's own envelope counts as an answer. A captive portal or proxy
/// page never completes an action or revokes a device.
fn decode<T: DeserializeOwned>(mut answer: Answer) -> Result<T, ClientError> {
    if answer.status != StatusCode::OK {
        return Err(refusal(&answer));
    }
    if answer.body["ok"] != true {
        return Err(ClientError::unavailable("not a CCCC response"));
    }
    serde_json::from_value(answer.body["result"].take())
        .map_err(|error| ClientError::unavailable(format!("unexpected response: {error}")))
}

fn refusal(answer: &Answer) -> ClientError {
    let Answer { status, body } = answer;
    let status = *status;
    let field = |name: &str| body["error"][name].as_str().unwrap_or_default().to_owned();
    let (code, detail) = (field("code"), field("message"));
    if body["ok"] != false || code.is_empty() {
        return ClientError::unavailable(format!("HTTP {status}"));
    }
    // A Host without any access token left answers `bootstrap_required`.
    if status == StatusCode::UNAUTHORIZED
        && matches!(code.as_str(), "auth_required" | "bootstrap_required")
    {
        return ClientError::Revoked;
    }
    // The Web server is up, but the Host behind it is not.
    if code == "daemon_unavailable" {
        return ClientError::unavailable(detail);
    }
    // Permanent reply-request rejections whose code happens to end with
    // `_unavailable` must never be retried as transient Busy errors.
    let permanent_request_rejection = matches!(
        code.as_str(),
        "requester_unavailable" | "question_unavailable"
    );
    let temporary = !permanent_request_rejection
        && (status.is_server_error()
            || matches!(
                status,
                StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS
            )
            || ["_busy", "_unavailable", "_unconfirmed"]
                .iter()
                .any(|suffix| code.ends_with(suffix)));
    if temporary {
        return ClientError::Busy { code, detail };
    }
    ClientError::Rejected {
        status: status.as_u16(),
        code,
        detail,
    }
}

/// Without the URL, which names the user's computer.
fn describe(error: &reqwest::Error) -> String {
    let kind = if error.is_timeout() {
        "timed out"
    } else if error.is_connect() {
        "could not connect"
    } else if error.is_decode() {
        "unreadable response"
    } else {
        "connection failed"
    };
    kind.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn parse_base_url_strips_cccc_ui_suffix_and_rejects_proxy_prefixes() {
        assert_eq!(
            parse_base_url("https://d-b1ff455e8c0fc05a.cccc.foo/ui")
                .expect("ui suffix")
                .as_str(),
            "https://d-b1ff455e8c0fc05a.cccc.foo/"
        );
        assert_eq!(
            parse_base_url("https://d-b1ff455e8c0fc05a.cccc.foo/ui/groups/g_1?tab=chat")
                .expect("ui subpath")
                .as_str(),
            "https://d-b1ff455e8c0fc05a.cccc.foo/"
        );
        assert!(parse_base_url("https://proxy.example.com/prefix").is_err());
        assert!(parse_base_url("https://user:pass@d-b1ff455e8c0fc05a.cccc.foo/ui").is_err());
    }

    #[test]
    fn parse_lan_url_accepts_private_and_local_and_rejects_public_or_loopback() {
        assert!(parse_lan_url("http://192.168.1.23:8848").is_ok());
        assert!(parse_lan_url("http://10.0.0.5:8848").is_ok());
        assert!(parse_lan_url("http://172.16.4.2:8848").is_ok());
        assert!(parse_lan_url("http://mac-studio.local:8848").is_ok());
        assert!(parse_lan_url("http://[fd00::1]:8848").is_ok());

        assert!(parse_lan_url("http://127.0.0.1:8848").is_err());
        assert!(parse_lan_url("http://localhost:8848").is_err());
        assert!(parse_lan_url("https://d-030f9486.cccc.foo").is_err());
        assert!(parse_lan_url("http://8.8.8.8:8848").is_err());
        assert!(parse_lan_url("http://192.168.1.23:8848/prefix").is_err());
    }

    async fn spawn_mock_host(
        listener: TcpListener,
        host_id: &'static str,
        hits: Arc<AtomicUsize>,
    ) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let hits = hits.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    hits.fetch_add(1, AtomicOrdering::SeqCst);
                    let body = serde_json::json!({
                        "ok": true,
                        "result": {
                            "host_id": host_id,
                            "server_time": chrono::Utc::now().timestamp()
                        }
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        })
    }

    #[tokio::test]
    async fn prefers_lan_falls_back_to_direct_and_recovers_back_to_lan() {
        let lan_listener = TcpListener::bind("127.0.0.1:0").await.expect("lan bind");
        let lan_addr = lan_listener.local_addr().expect("lan addr");
        let direct_listener = TcpListener::bind("127.0.0.1:0").await.expect("direct bind");
        let direct_addr = direct_listener.local_addr().expect("direct addr");

        let lan_hits = Arc::new(AtomicUsize::new(0));
        let direct_hits = Arc::new(AtomicUsize::new(0));
        let lan_task = spawn_mock_host(lan_listener, "host_1", lan_hits.clone()).await;
        let _direct_task = spawn_mock_host(direct_listener, "host_1", direct_hits.clone()).await;

        let link = Link {
            http: Http::new().expect("http"),
            host_id: "host_1".into(),
            lan: Some(Url::parse(&format!("http://{lan_addr}")).expect("lan url")),
            direct: Some(Url::parse(&format!("http://{direct_addr}")).expect("direct url")),
            relay: None,
        };
        let route = Arc::new(Route::new(Via::Lan));
        let api = HostApi {
            link,
            device_id: "dev_1".into(),
            credential: Arc::new(Credential::generate().expect("cred")),
            clock: Arc::new(AtomicI64::new(0)),
            route: route.clone(),
        };

        // 1. Both reachable: prefers LAN without touching Direct.
        let _: Value = api.get(&["host", "identity"], &[]).await.expect("lan ok");
        assert_eq!(route.via(), Via::Lan);
        assert_eq!(lan_hits.load(AtomicOrdering::SeqCst), 1);
        assert_eq!(direct_hits.load(AtomicOrdering::SeqCst), 0);

        // 2. LAN disappears (left Wi-Fi): falls back to Direct seamlessly.
        lan_task.abort();
        let _ = lan_task.await;
        let _: Value = api
            .get(&["host", "identity"], &[])
            .await
            .expect("fallback direct ok");
        assert_eq!(route.via(), Via::Direct);
        assert_eq!(direct_hits.load(AtomicOrdering::SeqCst), 1);

        // 3. LAN comes back on the same address: background probe switches route back to LAN.
        let rebound = TcpListener::bind(lan_addr).await.expect("rebind lan");
        let _lan_task2 = spawn_mock_host(rebound, "host_1", lan_hits.clone()).await;
        // Reset check deadline to avoid sleeping 5s in tests.
        route.0.lock().expect("lock").1 = None;
        let _: Value = api
            .get(&["host", "identity"], &[])
            .await
            .expect("direct ok while probing");
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if route.via() == Via::Lan {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("route switched back to LAN");
        assert!(lan_hits.load(AtomicOrdering::SeqCst) >= 2);
    }
}
