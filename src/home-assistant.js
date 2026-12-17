import { hasExplicitPower } from "./config.js";

const ACTIONS = {
  light: {
    toggle: { service: "toggle" },
    set_brightness: { service: "turn_on", field: "brightness_pct", min: 1, max: 100 },
  },
  switch: {
    toggle: { service: "toggle" },
  },
  input_boolean: {
    toggle: { service: "toggle" },
  },
  climate: {
    set_temperature: { service: "set_temperature", field: "temperature", min: 5, max: 35 },
  },
  cover: {
    open: { service: "open_cover" },
    close: { service: "close_cover" },
    stop: { service: "stop_cover" },
  },
  scene: {
    run: { service: "turn_on" },
  },
  script: {
    run: { service: "turn_on" },
  },
};

export function resolveAction(config, input) {
  const entityId = typeof input?.entityId === "string" ? input.entityId : "";
  const action = typeof input?.action === "string" ? input.action : "";
  const entry = config.rooms.flatMap((room) => room.entities).find((item) => item.entityId === entityId);
  if (!entry || entry.access !== "control") throw new RelayError(403, "Entity is not controllable.");

  const domain = entityId.split(".")[0];
  if (hasExplicitPower(entry)) {
    if ((action !== "turn_on" && action !== "turn_off") || input.value !== undefined) {
      throw new RelayError(400, "Action is not supported for this entity.");
    }
    return {
      entityId, domain, service: action, data: { entity_id: entityId },
      expectedState: action === "turn_on" ? "on" : "off",
    };
  }
  const mapping = (Object.hasOwn(ACTIONS, domain) && Object.hasOwn(ACTIONS[domain], action)) ? ACTIONS[domain][action] : null;
  if (!mapping) throw new RelayError(400, "Action is not supported for this entity.");

  const data = { entity_id: entityId };
  if (mapping.field) {
    if (typeof input.value !== "number" || !Number.isFinite(input.value)) {
      throw new RelayError(400, "Action requires a numeric value.");
    }
    if (input.value < mapping.min || input.value > mapping.max) {
      throw new RelayError(400, `Value must be between ${mapping.min} and ${mapping.max}.`);
    }
    data[mapping.field] = input.value;
  }
  return { entityId, domain, service: mapping.service, data };
}

export function createHomeAssistantClient({ baseUrl, token, fetchImpl = fetch }) {
  async function request(path, init = {}, { timeoutMs = 8_000, ignoreBody = false } = {}) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...init.headers,
      },
    });
    if (!response.ok) throw new Error(`Home Assistant returned ${response.status}.`);
    if (ignoreBody) {
      await response.body?.cancel().catch(() => {});
      return;
    }
    return response.json();
  }
  return {
    states: () => request("/states"),
    state: (entityId, timeoutMs) => request(`/states/${encodeURIComponent(entityId)}`, {}, { timeoutMs }),
    history: (entityIds, start, end) => {
      const query = new URLSearchParams({
        filter_entity_id: entityIds.join(","),
        end_time: end.toISOString(),
      });
      query.append("minimal_response", "");
      return request(`/history/period/${encodeURIComponent(start.toISOString())}?${query}`);
    },
    call: ({ domain, service, data, expectedState }) =>
      request(`/services/${domain}/${service}`, { method: "POST", body: JSON.stringify(data) }, { ignoreBody: Boolean(expectedState) }),
  };
}

export class RelayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
