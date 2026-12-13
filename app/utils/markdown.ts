import { marked, type Token, type Tokens } from "marked";
import { h, type VNodeChild } from "vue";

function safeHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:"].includes(url.protocol)
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function renderTokens(tokens: Token[]): VNodeChild[] {
  return tokens.map((token): VNodeChild => {
    const nested = () =>
      renderTokens(("tokens" in token && token.tokens) || []);
    switch (token.type) {
      case "space":
      case "def":
        return null;
      case "paragraph":
        return h("p", nested());
      case "heading":
        return h(`h${Math.min(6, Math.max(1, token.depth))}`, nested());
      case "text":
        return token.tokens ? nested() : token.text;
      case "escape":
      case "html":
        return token.text;
      case "strong":
      case "em":
      case "del":
        return h(token.type, nested());
      case "br":
        return h("br");
      case "hr":
        return h("hr");
      case "codespan":
        return h("code", { class: "ds-font-mono" }, token.text);
      case "code":
        return h("pre", [h("code", { class: "ds-font-mono" }, token.text)]);
      case "blockquote":
        return h("blockquote", nested());
      case "link": {
        const href = safeHref(token.href);
        return href
          ? h(
              "a",
              { href, target: "_blank", rel: "noopener noreferrer" },
              nested(),
            )
          : nested();
      }
      case "image":
        return token.text;
      case "list":
        return h(
          token.ordered ? "ol" : "ul",
          { start: token.ordered ? token.start : undefined },
          (token as Tokens.List).items.map((item) =>
            h("li", renderTokens(item.tokens)),
          ),
        );
      case "table":
        return h("div", { class: "ds-markdown-table" }, [
          h("table", [
            h("thead", [
              h(
                "tr",
                (token as Tokens.Table).header.map((cell) =>
                  h("th", renderTokens(cell.tokens)),
                ),
              ),
            ]),
            h(
              "tbody",
              (token as Tokens.Table).rows.map((row) =>
                h(
                  "tr",
                  row.map((cell) => h("td", renderTokens(cell.tokens))),
                ),
              ),
            ),
          ]),
        ]);
      default:
        return token.raw;
    }
  });
}

export function renderMarkdown(text: string): VNodeChild[] {
  return renderTokens(marked.lexer(text, { gfm: true, breaks: true }));
}
