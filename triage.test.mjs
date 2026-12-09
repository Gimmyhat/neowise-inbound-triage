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
  ["повреждённый UTF-8", Buffer.from('{"text":"\xc3("}', "latin1")],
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

test("Слишком большая заявка — HTTP 413", async () => {
  const body = JSON.stringify({ text: "а".repeat(40 * 1024) });
  assert.deepEqual(await post(body), { status: 413, body: { status: "payload_too_large" } });
});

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
      // Имитатор при [timeout] отвечает через 1200 мс. Ответ быстрее 1000 мс доказывает,
      // что сервер не ждал модель. Запас сверх 300 мс нужен для медленных машин CI.
      assert.ok(elapsed < 1_000, `HTTP-ответ за ${elapsed} мс: сервер ждал модель дольше лимита`);
    }
  });
}
