import { readFileSync } from "node:fs";
import { createServer } from "node:tls";
import { createServer as http } from "node:http";
import { createInterface } from "node:readline";

// Disposable SMTPS inbox on an internal network. No relay, disk or message logs.
const messages = [];
http((request, response) => {
  if (request.url !== "/messages") return response.writeHead(404).end();
  response.end(JSON.stringify(messages));
}).listen(8025);

createServer(
  {
    key: readFileSync("/key.pem"),
    cert: readFileSync("/cert.pem"),
  },
  (socket) => {
    socket.on("error", () => socket.destroy());
    const reply = (value) => socket.write(value + "\r\n");
    let from, to, lines;
    reply("220 smtp ESMTP");
    createInterface({ input: socket, crlfDelay: Infinity }).on(
      "line",
      (line) => {
        if (lines) {
          if (line !== ".") return lines.push(line.replace(/^\.\./, "."));
          messages.push({ from, to, raw: lines.join("\r\n") });
          lines = undefined;
          from = to = undefined;
          return reply("250 Accepted");
        }
        if (/^EHLO |^HELO /i.test(line)) return reply("250 smtp");
        if (/^MAIL FROM:/i.test(line)) from = line.match(/<([^>]+)>/)?.[1];
        else if (/^RCPT TO:/i.test(line)) {
          to = line.match(/<([^>]+)>/)?.[1];
          if (!to?.endsWith("@example.test") || to === "bounce@example.test") {
            to = undefined;
            return reply("550 Recipient rejected");
          }
        } else if (line === "DATA" && from && to) {
          lines = [];
          return reply("354 Send message");
        } else if (line === "QUIT") return socket.end("221 Bye\r\n");
        else return reply("500 Unexpected command");
        reply("250 OK");
      },
    );
  },
).listen(2465);
