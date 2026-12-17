# Changelog

## 0.4.0

- Add opt-in On and Off commands for the three reviewed household lighting switches.
- Report accepted commands separately when Home Assistant state has yet to confirm them.

## 0.3.0

- Allow explicitly reviewed Home Assistant input booleans to use the restricted toggle action.

## 0.2.0

- Add allowlist-gated, two-hour numeric history for HeyHey sparklines.
- Cap history requests at 12 entities and 90 points per series.

## 0.1.2

- Restrict the configuration editor to authenticated Supervisor Ingress traffic.

## 0.1.1

- Make the Ingress configuration editor work under Home Assistant's path prefix.
- Clarify Cloudflared routing through Green's LAN address.

## 0.1.0

- Initial restricted relay API.
- Room-based read/control allowlist.
- Local Home Assistant Ingress configuration editor.
