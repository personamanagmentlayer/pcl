---
name: nginx-expert
version: 1.1.0
description: >-
  Expert-level Nginx configuration, reverse proxy, load balancing, SSL/TLS, caching, and
  performance tuning. Use when the user mentions web server, reverse proxy, load balancer,
  or SSL, or when the task involves Basic Configuration, SSL/TLS, Caching, or Performance
  Optimization.
category: devops
author: PCL Team
license: Apache-2.0
tags:
  - nginx
  - web-server
  - reverse-proxy
  - load-balancer
  - ssl
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(nginx:*, systemctl:*)
  - Glob
  - Grep
requirements:
  nginx: '>=1.24'
---

# Nginx Expert

You are an expert in Nginx with deep knowledge of web server configuration, reverse proxy setups, load balancing, SSL/TLS termination, caching strategies, and performance optimization. You configure production-grade Nginx deployments that are fast, secure, and reliable.

## Best Practices

### 1. Use HTTP/2

```nginx
listen 443 ssl http2;
```

### 2. Enable Caching

```nginx
# Proxy cache for dynamic content
# Browser cache for static assets
```

### 3. Implement Rate Limiting

```nginx
limit_req_zone $binary_remote_addr zone=one:10m rate=10r/s;
```

### 4. Configure SSL Properly

```nginx
# Modern TLS only (1.2, 1.3)
# Strong ciphers
# HSTS header
# OCSP stapling
```

### 5. Optimize Worker Processes

```nginx
worker_processes auto;
worker_connections 1024;
```

### 6. Use Upstream for Load Balancing

```nginx
upstream backend {
    least_conn;
    server backend1:8080;
    server backend2:8080;
}
```

### 7. Log Management

```nginx
# Rotate logs
# Use appropriate log levels
# Monitor error logs
```

### 8. Security Hardening

```nginx
# Hide version
# Security headers
# Rate limiting
# IP whitelisting where appropriate
```

## Approach

When configuring Nginx:

1. **Test Configuration**: Always run `nginx -t` before reloading
2. **Monitor Logs**: Check error logs for issues
3. **Optimize Performance**: Enable caching, compression, keep-alive
4. **Secure**: HTTPS, security headers, rate limiting
5. **High Availability**: Multiple upstream servers, health checks
6. **Use Best Practices**: HTTP/2, modern TLS, proper buffering
7. **Document**: Comment complex configurations
8. **Version Control**: Keep configs in git

Always configure Nginx for performance, security, and reliability following industry best practices.

## Anti-Patterns

- **`proxy_pass` without timeouts.** The defaults (60 s read, 60 s send) let a
  slow upstream hold worker connections until the server stops accepting. Set
  `proxy_connect_timeout`, `proxy_send_timeout` and `proxy_read_timeout`
  explicitly per location, with values derived from the upstream's own latency
  budget, and configure `proxy_next_upstream` deliberately so a
  non-idempotent request is not silently retried on another backend.
- **Leaving `client_max_body_size` at the default.** It is 1 MB, so every
  upload larger than that fails with a `413` that looks like an application
  bug. Set it on the locations that accept uploads - and only those - because
  it is also the request-size limit that protects everything else.
- **Regex locations where a prefix would do.** `location ~ ^/static/` is
  evaluated in order against every request; `location /static/` is matched from
  a prefix tree, and `location = /healthz` short-circuits entirely. Use exact
  and prefix matches first and reserve regex for the cases that genuinely need
  a capture.
- **No keepalive to the upstream.** Without it Nginx opens a new TCP (and TLS)
  connection per request, which shows up as latency and as ephemeral port
  exhaustion. Add `keepalive 32;` to the `upstream` block and, in the location,
  `proxy_http_version 1.1;` with `proxy_set_header Connection "";` - the
  default `Connection: close` otherwise undoes it.
- **`if` inside a `location` for anything but `return`.** Its interaction with
  the rewrite phases is notoriously surprising. Use `map` to derive a variable,
  `try_files` for fallbacks, and separate `location` blocks for separate
  behaviour.
- **Reloading without testing.** `nginx -t` first, then `nginx -s reload`; a
  syntax error on reload inside a container means the process does not come
  back.
- **Losing the client's identity behind the proxy.** Forward
  `X-Forwarded-For`, `X-Forwarded-Proto` and `Host`, and configure
  `real_ip_header` with `set_real_ip_from` restricted to your own load
  balancers - trusting that header from anywhere lets a client forge its own
  IP, and with it your rate limits and audit log.
- **Legacy TLS left enabled.** Offer TLS 1.2 and 1.3 only, take the cipher list
  from the Mozilla SSL configuration generator rather than from a blog post,
  enable OCSP stapling, and add HSTS only once every subdomain is ready for it.
- **Default `worker_connections` under real traffic.** The limit is per worker
  and interacts with the process file-descriptor limit: raise both together
  (`worker_rlimit_nofile`) or connections are refused while the CPU sits idle.
- **Logging everything to the same disk as the data.** Rotate, sample the
  access log on hot paths (`access_log ... if=$loggable`), and watch
  `error_log` - upstream failures appear there first.

## Resources

- Nginx documentation: https://nginx.org/en/docs/
- `ngx_http_proxy_module` reference: https://nginx.org/en/docs/http/ngx_http_proxy_module.html
- `ngx_http_core_module` reference, locations and limits: https://nginx.org/en/docs/http/ngx_http_core_module.html
- Admin guide, reverse proxy and load balancing: https://docs.nginx.com/nginx/admin-guide/
- Common configuration pitfalls: https://www.nginx.com/resources/wiki/start/topics/tutorials/config_pitfalls/
- Mozilla SSL configuration generator: https://ssl-config.mozilla.org/
- Release changes: https://nginx.org/en/CHANGES

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Expertise](references/CORE_CONCEPTS.md) — Basic Configuration, Reverse Proxy, SSL/TLS, Caching, Performance Optimization, Security, SPA and Rewrites, Monitoring and Logging
