import assert from "node:assert/strict";
import { join } from "node:path";

/** Exercise the actual resource and structured read produced by the demo computer. */
export async function chatCard(url, engine, launcher, shots) {
  const modern = async (method, params) => {
    const version = "2026-07-28";
    const reply = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Mcp-Protocol-Version": version,
        "Mcp-Method": method,
        "Mcp-Name": params.name ?? params.uri,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { "io.modelcontextprotocol/ui": {} },
            },
          },
        },
      }),
    });
    assert.equal(reply.status, 200);
    const body = await reply.json();
    assert.ok(body.result);
    return body.result;
  };
  const [resource] = (await modern("resources/read", { uri: "ui://ghost/chat" })).contents;
  const read = await modern("tools/call", { name: "read", arguments: { chat: "c1" } });
  const data = read._meta.ghost;
  assert.equal(data.chat, "c1");
  assert.equal(data.title, "Fix the login form");
  const browser = await launcher.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 480, height: 430 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(String(err)));
    page.on("request", (request) => errors.push(request.resourceType()));
    await page.setContent(
      '<style>*{margin:0;border:0}iframe{width:100%;height:100%}</style><iframe sandbox="allow-scripts" title="Chat"></iframe>',
    );
    await page.evaluate(
      ({ html, data }) => {
        const frame = document.querySelector("iframe");
        window.records = [];
        window.addEventListener("message", ({ source, data: msg }) => {
          if (source !== frame.contentWindow) return;
          window.records.push(msg);
          const tell = (message) => source.postMessage({ jsonrpc: "2.0", ...message }, "*");
          if (msg.method === "ui/initialize")
            tell({ id: msg.id, result: { hostContext: { theme: "light" } } });
          if (msg.method === "ui/notifications/initialized")
            tell({ method: "ui/notifications/tool-result", params: { _meta: { ghost: data } } });
          if (msg.method === "tools/call") tell({ id: msg.id, result: { content: [] } });
        });
        frame.srcdoc = html;
      },
      { html: resource.text, data },
    );
    const card = page.frameLocator("iframe");
    await card.getByText("Fix the login form", { exact: true }).waitFor({ timeout: 12000 });
    const title = '<img src=x onerror="alert(1)">';
    await page.evaluate(
      ({ data, title }) =>
        document.querySelector("iframe").contentWindow.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: { _meta: { ghost: { ...data, status: "working", title } } },
          },
          "*",
        ),
      { data, title },
    );
    await card.getByText(title, { exact: true }).waitFor();
    assert.equal(await card.locator("h1 img").count(), 0);
    for (const width of [320, 480])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height: 430 });
        await page.evaluate(
          ({ data, theme }) => {
            const host = document.querySelector("iframe").contentWindow;
            host.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/host-context-changed",
                params: { theme },
              },
              "*",
            );
            host.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/tool-result",
                params: {
                  _meta: {
                    ghost: {
                      ...data,
                      status: "working",
                      files: 2,
                      checks: "running",
                      last: "The form now checks the email address. I’m running the login tests.",
                    },
                  },
                },
              },
              "*",
            );
          },
          { data, theme },
        );
        await card.locator('html[data-theme="' + theme + '"]').waitFor();
        await card.getByRole("button", { name: "Stop" }).waitFor();
        await card.getByText("2 files changed · Last checks running").waitFor();
        assert.ok(
          await card.locator("html").evaluate((root) => root.scrollWidth <= root.clientWidth),
        );
        if (shots)
          await card
            .locator("main")
            .screenshot({ path: join(shots, engine + "-card-" + width + "-" + theme + ".png") });
      }
    await card.getByRole("textbox").fill("Check the mobile view too.");
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await card.getByRole("button", { name: "Stop" }).click();
    await card.getByText("Stop requested.").waitFor();
    const calls = await page.evaluate(() =>
      window.records.filter((r) => r.method === "tools/call").map((r) => r.params),
    );
    assert.deepEqual(calls, [
      {
        name: "send",
        arguments: { chat: "c1", text: "Check the mobile view too.", now: true, wait: 0 },
      },
      { name: "stop", arguments: { chat: "c1" } },
    ]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
