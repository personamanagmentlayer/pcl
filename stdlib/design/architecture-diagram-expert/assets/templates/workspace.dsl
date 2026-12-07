workspace "Shop" "C4 model of the Shop — context, containers, deployment" {

    !identifiers hierarchical

    model {
        customer = person "Customer" "Buys products online"
        psp = softwareSystem "Payment provider" "Card payments" {
            tags "External"
        }
        shop = softwareSystem "Shop" "Catalogue, checkout and order tracking" {
            web = container "Web App" "Catalogue, cart and checkout UI" "Next.js"
            api = container "Orders API" "Validates and places orders" "Go"
            db = container "Orders DB" "Orders and order lines" "PostgreSQL" {
                tags "Database"
            }
            topic = container "order-events" "OrderPlaced, OrderPaid" "Kafka topic" {
                tags "Queue"
            }
        }

        customer -> shop.web "Browses and orders using" "HTTPS"
        shop.web -> shop.api "Places orders" "HTTPS/JSON"
        shop.api -> shop.db "Reads and writes orders" "SQL/TLS"
        shop.api -> psp "Authorises payment" "HTTPS/REST"
        shop.api -> shop.topic "Publishes OrderPlaced" "Kafka/TLS" {
            tags "Async"
        }

        live = deploymentEnvironment "Live" {
            deploymentNode "Cloud provider" "" "eu-west" {
                deploymentNode "Kubernetes cluster" "" "3 nodes" {
                    containerInstance shop.web
                    containerInstance shop.api
                }
                deploymentNode "Managed PostgreSQL" "" "Multi-AZ" {
                    containerInstance shop.db
                }
            }
        }
    }

    views {
        systemContext shop "context" {
            include *
            autoLayout lr
        }
        container shop "containers" {
            include *
            autoLayout lr
        }
        deployment shop "Live" "deployment" {
            include *
            autoLayout tb
        }
        dynamic shop "checkout" "Place an order" {
            customer -> shop.web "Submits cart"
            shop.web -> shop.api "POST /orders"
            shop.api -> psp "Authorises payment"
            shop.api -> shop.db "Stores order"
            autoLayout lr
        }
        styles {
            element "Person" {
                shape person
            }
            element "Database" {
                shape cylinder
            }
            element "Queue" {
                shape pipe
            }
            element "External" {
                background "#6B6B6B"
                color "#FFFFFF"
            }
            relationship "Async" {
                style dashed
            }
        }
    }
}
