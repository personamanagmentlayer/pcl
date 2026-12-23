# Shop architecture

![Shop container view: customer, web app, orders API, database, event bus and fulfilment worker — long description in architecture/shop.md](architecture/shop.svg)

```mermaid
---
title: Checkout
config:
  look: classic
  theme: default
---
flowchart LR
    accTitle: Checkout
    accDescr: The web app calls the orders API, which stores the order.
    web["Web App [Container: Next.js]"] -->|"Places orders [HTTPS]"| api["Orders API [Container: Go]"]
    api -->|"Writes orders [SQL]"| db[("Orders DB [Database: PostgreSQL]")]
    subgraph legend["Legend"]
        k1["Solid arrow: synchronous call"]
    end
```
