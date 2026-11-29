# Saldos

PWA para ver el saldo restante de varias cuentas de APIs (Anthropic, ElevenLabs, X, OpenRouter, DeepSeek y cuentas manuales).

- Las claves se guardan solo en el dispositivo (localStorage); este repositorio no contiene ninguna.
- Anthropic y X necesitan un proxy CORS propio: ver `worker.js` (Cloudflare Workers).
