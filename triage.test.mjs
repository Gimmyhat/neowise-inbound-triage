import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { server } from "./server.mjs";

let endpoint;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  endpoint = `http://127.0.0.1:${server.address().port}/api/triage`;
});

after(() => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

async function post(body) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(3_000),
  });
  return { status: response.status, body: await response.json() };
}

for (const [name, body] of [
  ["нет тела", ""],
  ["битый JSON", '{"text":'],
  ["JSON null", "null"],
  ["нет поля text", "{}"],
  ["text содержит число", '{"text":42}'],
  ["text содержит пустую строку", '{"text":""}'],
  ["text содержит только пробелы", '{"text":"  "}'],
]) {
  test(`Некорректная заявка — ${name}`, async () => {
    assert.deepEqual(await post(body), { status: 400, body: { status: "invalid_input" } });
  });
}

for (const [text, topic] of [
  ["Когда будет доставка?", "delivery"],
  ["Какая цена заказа?", "pricing"],
  ["Как связаться с менеджером?", "other"],
]) {
  test(`Готовый черновик для темы ${topic}`, async () => {
    const response = await post(JSON.stringify({ text }));
    assert.equal(typeof response.body.draft, "string");
    assert.ok(response.body.draft.trim());
    assert.deepEqual(response, {
      status: 200,
      body: { status: "ready", topic, draft: response.body.draft },
    });
  });
}

for (const marker of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`Ручной разбор при сбое ${marker}`, async (context) => {
    const started = performance.now();
    const response = await post(JSON.stringify({ text: marker }));
    const elapsed = Math.round(performance.now() - started);
    assert.deepEqual(response, {
      status: 200,
      body: { status: "manual_review", topic: null, draft: null },
    });

    if (marker === "[timeout]") {
      context.diagnostic(`HTTP-ответ за ${elapsed} мс`);
      assert.ok(elapsed < 850, "HTTP-ответ должен прийти до завершения задержки модели в 1200 мс");
    }
  });
}
