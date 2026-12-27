//! 发布工具：用与桌面更新器相同的验证库核对公钥、包体和签名版本后，才输出更新清单。
use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use serde_json::json;
use std::{env, fs};

fn main() -> Result<(), &'static str> {
    let version = env!("CARGO_PKG_VERSION");
    let filename = format!("4C_{version}_aarch64.app.tar.gz");
    let dir = env::args_os().nth(1).ok_or("缺少更新包目录")?;
    let dir = std::path::Path::new(&dir);
    let package = fs::read(dir.join(&filename)).map_err(|_| "找不到本次更新包")?;
    let encoded =
        fs::read_to_string(dir.join(format!("{filename}.sig"))).map_err(|_| "缺少签名")?;
    let key = env::var("TAURI_UPDATER_PUBKEY").map_err(|_| "缺少更新公钥")?;
    let decode = |text: &str| {
        STANDARD
            .decode(text.trim())
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .ok_or("更新签名编码无效")
    };
    let key = PublicKey::decode(&decode(&key)?).map_err(|_| "更新公钥无效")?;
    let signature = Signature::decode(&decode(&encoded)?).map_err(|_| "更新签名无效")?;
    key.verify(&package, &signature, true)
        .map_err(|_| "更新包与签名或公钥不匹配")?;
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|v| v.strip_prefix("version:"));
    if signed != Some(version) {
        return Err("签名未绑定当前版本");
    }
    let url = format!(
        "{}/releases/download/v{version}/{filename}",
        env!("CARGO_PKG_REPOSITORY")
    );
    let manifest = json!({"version":version, "platforms":{"darwin-aarch64":{
        "url":url, "signature":encoded.trim()
    }}});
    println!("{manifest}");
    Ok(())
}
