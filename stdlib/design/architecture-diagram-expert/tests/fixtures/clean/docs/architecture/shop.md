# Shop — container view

**Question answered:** Which deployable units make up the Shop, and how does an order flow between them?

_level: container · audience: Engineering, on-call · status: current · owner: platform-architecture · version: 1.2.0 · updated: 2026-10-18_

**Short alt text:** Shop — container view. 7 elements and 6 relationships. See the long description for the full list.

## Elements

- **Customer** [Person] — Buys products online
- **Shop** [Software System] — Online store
  - **Web App** [Container: Next.js] — Catalogue, cart and checkout UI
  - **Orders API** [Container: Go] — Validates and places orders
  - **Orders DB** [Database: PostgreSQL 17] — Orders and order lines
  - **Order events** [Queue: Kafka] — OrderPlaced, OrderPaid
  - **Fulfilment Worker** [Container: Go] — Reserves stock, books shipping
- **Payment Provider** [External Software System] — Card payments

## Relationships

- Customer → Web App: Browses and orders using [HTTPS]
- Web App → Orders API: Places orders [HTTPS/JSON]
- Orders API → Orders DB: Reads and writes orders [SQL/TLS]
- Orders API → Payment Provider: Authorises payment [HTTPS/REST]
- Orders API → Order events: Publishes OrderPlaced [Kafka/TLS] (async)
- Order events → Fulfilment Worker: Delivers OrderPlaced [Kafka/TLS] (async)
