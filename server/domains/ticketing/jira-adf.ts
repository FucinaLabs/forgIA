import { Lexer, type Token, type TokensList, type Tokens } from "marked";

interface Node {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: Node[];
  version?: number;
}
const text = (value: string): Node[] =>
  value ? [{ type: "text", text: value }] : [];
const safeLink = (value: string) => /^(https?:\/\/|mailto:)/i.test(value);

function inline(tokens: Token[]): Node[] {
  return tokens.flatMap((token): Node[] => {
    switch (token.type) {
      case "strong":
      case "em":
      case "del": {
        const mark = token.type === "del" ? "strike" : token.type;
        return inline(token.tokens ?? []).map((node) => ({
          ...node,
          marks: [...(node.marks ?? []), { type: mark }],
        }));
      }
      case "codespan":
        return [{ type: "text", text: token.text, marks: [{ type: "code" }] }];
      case "br":
        return [{ type: "hardBreak" }];
      case "link": {
        const nodes = inline(token.tokens ?? []);
        return safeLink(token.href)
          ? nodes.map((node) => ({
              ...node,
              marks: [
                ...(node.marks ?? []),
                { type: "link", attrs: { href: token.href } },
              ],
            }))
          : text(token.raw);
      }
      case "image":
      case "html":
        return text(token.raw);
      case "escape":
        return text(token.text);
      case "text":
        return token.tokens ? inline(token.tokens) : text(token.text);
      default:
        return text(token.raw);
    }
  });
}
function blocks(tokens: Token[] | TokensList): Node[] {
  return tokens.flatMap((token): Node[] => {
    switch (token.type) {
      case "space":
        return [];
      case "heading":
        return [
          {
            type: "heading",
            attrs: { level: token.depth },
            content: inline(token.tokens ?? []),
          },
        ];
      case "paragraph":
      case "text":
        return [
          {
            type: "paragraph",
            content: token.tokens ? inline(token.tokens) : text(token.text),
          },
        ];
      case "code":
        return [
          {
            type: "codeBlock",
            ...(token.lang
              ? { attrs: { language: token.lang.split(/\s/)[0] } }
              : {}),
            content: text(token.text),
          },
        ];
      case "hr":
        return [{ type: "rule" }];
      case "blockquote":
        return [{ type: "blockquote", content: blocks(token.tokens ?? []) }];
      case "list":
        return [
          {
            type: token.ordered ? "orderedList" : "bulletList",
            ...(token.ordered ? { attrs: { order: token.start || 1 } } : {}),
            content: (token as Tokens.List).items.map((item) => {
              const content = blocks(item.tokens);
              if (item.task) {
                const first = content[0];
                if (first?.type === "paragraph")
                  first.content = [
                    ...text(item.checked ? "[x] " : "[ ] "),
                    ...(first.content ?? []),
                  ];
              }
              return {
                type: "listItem",
                content: content.length
                  ? content
                  : [{ type: "paragraph", content: [] }],
              };
            }),
          },
        ];
      case "table":
        return [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: (token as Tokens.Table).header.map((cell) => ({
                  type: "tableHeader",
                  content: [
                    { type: "paragraph", content: inline(cell.tokens) },
                  ],
                })),
              },
              ...(token as Tokens.Table).rows.map((row) => ({
                type: "tableRow",
                content: row.map((cell) => ({
                  type: "tableCell",
                  content: [
                    { type: "paragraph", content: inline(cell.tokens) },
                  ],
                })),
              })),
            ],
          },
        ];
      default:
        return [{ type: "paragraph", content: text(token.raw) }];
    }
  });
}
export function markdownToJira(value: string) {
  return {
    type: "doc",
    version: 1,
    content: blocks(Lexer.lex(value, { gfm: true })),
  };
}

/** Fail closed on unknown content rather than silently dropping ticket information. */
export function jiraToMarkdown(value: unknown): string {
  let count = 0;
  function render(input: unknown, depth = 0): string {
    if (++count > 20000 || depth > 64 || !input || typeof input !== "object")
      throw new Error("jira-document-unsupported");
    const node = input as Node;
    if (typeof node.type !== "string")
      throw new Error("jira-document-unsupported");
    const children = () =>
      (node.content ?? []).map((child) => render(child, depth + 1)).join("");
    switch (node.type) {
      case "doc":
        if (node.version !== 1) throw new Error("jira-document-unsupported");
        return children();
      case "text": {
        if (typeof node.text !== "string")
          throw new Error("jira-document-unsupported");
        let result = node.text.replace(/([\\`*_\[\]<>])/g, "\\$1");
        for (const mark of node.marks ?? []) {
          if (mark.type === "code") {
            const fence = "`".repeat(
              Math.max(
                1,
                ...(node.text.match(/`+/g) ?? []).map((v) => v.length + 1),
              ),
            );
            result = `${fence} ${node.text} ${fence}`;
          } else if (mark.type === "strong") result = `**${result}**`;
          else if (mark.type === "em") result = `*${result}*`;
          else if (mark.type === "strike") result = `~~${result}~~`;
          else if (mark.type === "link" && typeof mark.attrs?.href === "string")
            result = safeLink(mark.attrs.href)
              ? `[${result}](<${mark.attrs.href.replace(/[<>\s]/g, (c) => encodeURIComponent(c))}>)`
              : `${result} (${mark.attrs.href})`;
        }
        return result;
      }
      case "hardBreak":
        return "\n";
      case "paragraph":
        return children() + "\n\n";
      case "heading":
        return `${"#".repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 1)))} ${children()}\n\n`;
      case "bulletList":
      case "orderedList":
        return (
          (node.content ?? [])
            .map((child, i) => {
              const prefix =
                node.type === "bulletList"
                  ? "- "
                  : `${(Number(node.attrs?.order) || 1) + i}. `;
              return (
                prefix +
                render(child, depth + 1)
                  .trim()
                  .replace(/\n/g, "\n  ") +
                "\n"
              );
            })
            .join("") + "\n"
        );
      case "listItem":
        return children();
      case "blockquote":
        return (
          children()
            .trim()
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n") + "\n\n"
        );
      case "codeBlock": {
        const content = (node.content ?? [])
          .map((child) => {
            if (child.type !== "text" || typeof child.text !== "string")
              throw new Error("jira-document-unsupported");
            return child.text;
          })
          .join("");
        const fence = "`".repeat(
          Math.max(3, ...(content.match(/`+/g) ?? []).map((v) => v.length + 1)),
        );
        return `${fence}${typeof node.attrs?.language === "string" ? node.attrs.language.replace(/[\r\n`]/g, "") : ""}\n${content}\n${fence}\n\n`;
      }
      case "rule":
        return "---\n\n";
      case "panel":
      case "expand":
      case "nestedExpand":
        return (
          (typeof node.attrs?.title === "string"
            ? node.attrs.title + "\n\n"
            : "") + children()
        );
      case "table":
        return (
          (node.content ?? [])
            .map((row, i) => {
              const cells = (row.content ?? []).map((cell) =>
                render(cell, depth + 2)
                  .trim()
                  .replace(/\|/g, "\\|")
                  .replace(/\n/g, "<br>"),
              );
              return (
                `| ${cells.join(" | ")} |\n` +
                (i === 0 ? `| ${cells.map(() => "---").join(" | ")} |\n` : "")
              );
            })
            .join("") + "\n"
        );
      case "tableCell":
      case "tableHeader":
        return children();
      case "mention":
      case "emoji":
      case "status":
      case "date": {
        const label =
          node.attrs?.text ?? node.attrs?.shortName ?? node.attrs?.timestamp;
        if (typeof label !== "string")
          throw new Error("jira-document-unsupported");
        return label;
      }
      case "inlineCard":
      case "blockCard":
        if (typeof node.attrs?.url === "string") return node.attrs.url;
        throw new Error("jira-document-unsupported");
      default:
        throw new Error("jira-document-unsupported");
    }
  }
  if (value === null || value === undefined) return "";
  if ((value as Node).type !== "doc")
    throw new Error("jira-document-unsupported");
  return render(value).trim();
}
