#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ThreadApproval: View {
    let request: ThreadInteraction
    let disabled: Bool
    let submit: (JSONValue) -> Void
    @State private var input = ""
    @State private var selections: [String: Set<String>] = [:]
    private var data: JSONValue { request.raw }
    private var kind: String { data.threadString("kind") }
    private var questions: [JSONValue] { data.threadArray("questions") }
    private var choices: [String] { data.threadArray("choices").compactMap(\.stringValue) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(chetString("permission"), systemImage: "hand.raised")
                .font(.caption.weight(.medium)).foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment: .leading, spacing: 9) {
                    Text(data.threadString("title")).font(.subheadline.weight(.medium)).textSelection(.enabled)
                    ForEach(["overview", "message", "plan"], id: \.self) { field in
                        let message = data.threadString(field)
                        if !message.isEmpty { Text(message).font(.footnote).textSelection(.enabled) }
                    }
                    if !choices.isEmpty {
                        ForEach(choices.indices, id: \.self) { index in
                            Button(choices[index]) { submit(.object(["choice_index": .integer(Int64(index))])) }
                                .frame(minHeight: 40)
                        }
                    } else if kind == "question" {
                        questionsView
                    } else if ["pi_select", "pi_input", "pi_editor"].contains(kind) {
                        inputView
                    } else {
                        HStack {
                            Button(chetString("deny"), role: .destructive) {
                                if kind == "plan" { outcome("rejected") } else { submit(.bool(false)) }
                            }.buttonStyle(.bordered)
                            Spacer()
                            Button(chetString("approve")) {
                                if kind == "plan" { outcome("accepted") } else { submit(.bool(true)) }
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(NativeDesign.Palette.accentPrimary)
                            .foregroundStyle(NativeDesign.Palette.inkInverse)
                            .accessibilityIdentifier("thread.approve")
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: 195)
        }
        .padding(12)
        .background(NativeDesign.Palette.secondarySurface, in: RoundedRectangle(cornerRadius: 16))
        .padding(.horizontal, 14)
        .disabled(disabled)
        .accessibilityIdentifier("thread.approval")
        .onAppear { input = kind == "pi_select" ? "" : data.threadString("prefill") }
    }

    private func outcome(_ kind: String) {
        submit(.object(["outcome": .object(["outcome": .string(kind)])]))
    }

    @ViewBuilder private var inputView: some View {
        if kind == "pi_select" {
            Picker(chetString("choose"), selection: $input) {
                Text(chetString("choose")).tag("")
                ForEach(data.threadArray("options").compactMap(\.stringValue), id: \.self) { item in
                    Text(item).tag(item)
                }
            }
        } else {
            TextField(data.threadString("placeholder"), text: $input, axis: .vertical)
                .lineLimit(1...5).textFieldStyle(.roundedBorder)
        }
        HStack {
            Button(L10n.t("common.cancel")) { submit(.object(["cancelled": .bool(true)])) }
            Spacer()
            Button(chetString("submit")) { submit(.object(["value": .string(input)])) }
                .buttonStyle(.borderedProminent)
                .tint(NativeDesign.Palette.accentPrimary)
                .foregroundStyle(NativeDesign.Palette.inkInverse).disabled(kind == "pi_select" && input.isEmpty)
        }
    }

    @ViewBuilder private var questionsView: some View {
        ForEach(questions.indices, id: \.self) { index in
            let question = questions[index]
            let id = question.threadString("id")
            Text(question.threadString("prompt")).font(.subheadline)
            let options = question.threadArray("options")
            ForEach(options.indices, id: \.self) { position in
                let item = options[position]
                let key = item.threadString("id")
                let checked = selections[id]?.contains(key) == true
                Button {
                    if checked { selections[id]?.remove(key) }
                    else if question["allowMultiple"]?.boolValue == true { selections[id, default: []].insert(key) }
                    else { selections[id] = [key] }
                } label: {
                    Label(item.threadString("label"), systemImage: checked ? "checkmark.circle.fill" : "circle")
                        .frame(minHeight: 36)
                }
            }
        }
        HStack {
            Button(chetString("skip")) { outcome("skipped") }
            Spacer()
            Button(chetString("submit")) {
                let answers: [JSONValue] = questions.map { q in
                    let id = q.threadString("id")
                    let selected = q.threadArray("options").map { $0.threadString("id") }
                        .filter { selections[id]?.contains($0) == true }
                    return .object(["questionId": .string(id), "selectedOptionIds": .array(selected.map(JSONValue.string))])
                }
                submit(.object(["outcome": .object(["outcome": .string("answered"), "answers": .array(answers)])]))
            }
            .buttonStyle(.borderedProminent)
            .tint(NativeDesign.Palette.accentPrimary)
            .foregroundStyle(NativeDesign.Palette.inkInverse)
            .disabled(questions.isEmpty || questions.contains { selections[$0.threadString("id")]?.isEmpty != false })
        }
    }
}
#endif
