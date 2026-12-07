/**
 * Telemetry is off in tests unless a test turns it on.
 *
 * Every `HTTPRegistryServer` started the OpenTelemetry SDK and a Prometheus
 * listener on the fixed port 9464, so the test processes of a parallel run
 * competed for that port, and every server paid the SDK start-up cost in tests
 * that are not about telemetry. A test that exercises telemetry sets
 * `TELEMETRY_ENABLED=true` itself, with a port it obtained from the system,
 * and restores the variable afterwards.
 *
 * Only a default: a run started with `TELEMETRY_ENABLED` set keeps its value.
 */

process.env.TELEMETRY_ENABLED ??= 'false';
