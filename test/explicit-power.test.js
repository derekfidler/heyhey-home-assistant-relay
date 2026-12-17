import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateConfigText } from "../src/config.js";

const ids = ["switch.tv_lights", "switch.dinner_lights", "switch.house_lights"];
const yaml = entries => `version: 1
rooms:
  - id: whole_home
    name: Whole home
    entities: ${JSON.stringify(entries)}
`;
const control = (entity_id, explicit_power) => ({ entity_id, access: "control", explicit_power });

test("the opt-in requires an exact reviewed entity and control access", () => {
  for (const entity of [control("switch.unrelated", true), control("light.tv_lights", true),
    control(ids[0], "true"), { ...control(ids[0], true), access: "read" }]) {
    assert.throws(() => validateConfigText(yaml([entity])), /explicit.power/i);
  }
});

test("relay sends each exact service once and distinguishes accepted from confirmed state", { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "heyhey-explicit-power-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = "inert-fixture-bearer-secret-32-characters";
  const configPath = join(dir, "entities.yaml");
  const optionsPath = join(dir, "options.json");
  const entries = [...ids.map(id => control(id, true)), control("switch.unrelated"), control("scene.dinner")];
  await writeFile(configPath, yaml(entries));
  await writeFile(optionsPath, JSON.stringify({ relay_secret: secret }));
  const state = new Map(entries.map(({ entity_id }) => [entity_id, "off"]));
  const writes = [];
  let mode = "confirmed";
  const ha = createServer(async (req, res) => {
    const snapshot = entity_id => ({ entity_id, state: state.get(entity_id), attributes: {} });
    if (req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      writes.push({ path: req.url, body });
      if (mode === "rejected") { res.writeHead(500).end(); return; }
      if (mode === "confirmed") state.set(body.entity_id, req.url.endsWith("turn_on") ? "on" : "off");
      res.writeHead(200).end(req.url.includes("/scene/") ? "[]" : "");
    } else if (req.url === "/api/states") {
      res.end(JSON.stringify([...state.keys()].map(snapshot)));
    } else if (req.url.startsWith("/api/states/")) {
      if (mode === "readback_error") { res.writeHead(503).end(); return; }
      if (mode === "readback_timeout") return;
      res.end(JSON.stringify(snapshot(decodeURIComponent(req.url.split("/").at(-1)))));
    } else {
      res.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  await once(ha, "listening");
  t.after(() => { ha.closeAllConnections(); ha.close(); });
  const relay = spawn(process.execPath, ["src/server.js"], {
    env: { PATH: process.env.PATH, PORT: "0", CONFIG_PATH: configPath, OPTIONS_PATH: optionsPath,
      HA_BASE_URL: `http://127.0.0.1:${ha.address().port}/api`, SUPERVISOR_TOKEN: "inert" },
  });
  t.after(() => relay.kill());
  const [line] = await once(relay.stdout, "data");
  const port = String(line).match(/port (\d+)/)?.[1];
  assert.ok(port);
  const request = (path, body, auth = secret) => fetch(`http://127.0.0.1:${port}/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${auth}` },
    body: body && JSON.stringify(body),
  });
  const getCatalog = async () => (await (await request("entities")).json()).rooms[0].entities;
  assert.equal((await request("actions", { entityId: ids[0], action: "turn_on" }, "wrong")).status, 401);
  assert.equal((await request("actions", { entityId: "switch.missing", action: "turn_on" })).status, 403);
  for (const body of [
    { entityId: "switch.unrelated", action: "turn_on" },
    { entityId: "switch.unrelated", action: "turn_off" },
    { entityId: ids[0], action: "toggle" },
    { entityId: ids[0], action: "turn_on", value: 1 },
  ]) assert.equal((await request("actions", body)).status, 400);
  assert.equal(writes.length, 0);

  const catalog = await getCatalog();
  for (const id of ids) {
    assert.deepEqual(catalog.find(e => e.entityId === id).capabilities, ["turn_on", "turn_off"]);
    for (const action of ["turn_on", "turn_off"]) {
      const response = await request("actions", { entityId: id, action });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.outcome, "confirmed");
      assert.equal(result.entity.state, action.slice(5));
      assert.deepEqual(writes.at(-1), { path: `/api/services/switch/${action}`, body: { entity_id: id } });
    }
  }
  assert.equal(writes.length, 6);
  assert.deepEqual(catalog.find(e => e.entityId === "switch.unrelated").capabilities, ["toggle"]);
  assert.deepEqual(catalog.find(e => e.entityId === "scene.dinner").capabilities, ["run"]);
  const legacy = await request("actions", { entityId: "scene.dinner", action: "run" });
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).outcome, undefined);
  assert.deepEqual(writes.at(-1), { path: "/api/services/scene/turn_on", body: { entity_id: "scene.dinner" } });

  for (const [phase, observed] of [["stale", "off"], ["readback_error", "unavailable"], ["readback_timeout", "unavailable"]]) {
    mode = phase;
    state.set(ids[0], "off");
    const count = writes.length;
    const response = await request("actions", { entityId: ids[0], action: "turn_on" });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.outcome, "accepted");
    assert.equal(result.entity.state, observed);
    state.set(ids[0], "on");
    assert.equal((await getCatalog()).find(e => e.entityId === ids[0]).state, "on");
    assert.equal(writes.length, count + 1);
  }
  mode = "rejected";
  assert.equal((await request("actions", { entityId: ids[0], action: "turn_off" })).status, 502);
});
