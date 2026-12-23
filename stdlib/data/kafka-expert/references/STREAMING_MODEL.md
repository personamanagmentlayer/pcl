# Kafka: Partitions, Consumer Groups, Delivery Semantics and Retention

Read this when a guarantee is at stake: ordering, duplicate delivery, data
loss, or what happens during a rebalance. The SKILL.md body shows the client
calls; this file covers the model they rely on, because every Kafka surprise
traces back to one of the four sections below.

## Partitions, keys and ordering

A topic is a set of partitions; a partition is an append-only log with
monotonic offsets.

- **Ordering is guaranteed per partition, never per topic.** If two events must
  be processed in order, they must land in the same partition.
- **The key decides the partition.** The default partitioner hashes the
  serialised key (murmur2) modulo the partition count. Same key, same
  partition, therefore ordered relative to each other. A `null` key means the
  producer batches to whichever partition is convenient (the sticky
  partitioner), which maximises throughput and gives up ordering entirely.
- **Choose the key as the entity whose history must stay in order** - account
  id, device id, aggregate id. Not a timestamp (one hot partition), not a
  random UUID per event (no ordering at all), not a low-cardinality enum such
  as a country code with three values (most partitions idle).
- **Adding partitions breaks the key-to-partition mapping.** Existing keys
  rehash to different partitions, so a key's new events can be consumed before
  its old ones. Size the partition count up front: it bounds the maximum
  parallelism of one consumer group (extra consumers simply sit idle), and
  reducing it is not possible at all.
- A partition is also the unit of replication. `replication.factor=3` with
  `min.insync.replicas=2` is the standard production setting: it survives one
  broker loss while still accepting `acks=all` writes.

```python
from kafka import KafkaProducer
import json, os

producer = KafkaProducer(
    bootstrap_servers=os.environ["KAFKA_BOOTSTRAP_SERVERS"].split(","),
    key_serializer=lambda k: k.encode("utf-8"),
    value_serializer=lambda v: json.dumps(v).encode("utf-8"),
    acks="all",                 # all in-sync replicas must persist
    enable_idempotence=True,    # no duplicates from producer retries
    max_in_flight_requests_per_connection=5,  # idempotence allows up to 5
    linger_ms=10,               # small wait buys much larger batches
    compression_type="lz4",
)

# The key is the entity whose event order must be preserved.
producer.send("user-events", key="user-123", value={"event": "login"})
producer.flush()
```

## Consumer groups and rebalancing

A consumer group is a set of consumers sharing a `group.id`. The group
coordinator assigns each partition to **exactly one** member; a partition is
never consumed twice within a group, and two groups reading the same topic are
independent.

What triggers a rebalance: a member joining or leaving, a member being declared
dead, a change in the topic's partition count, or a subscription change.

The failure modes to know:

- **`max.poll.interval.ms` exceeded.** If processing a batch takes longer than
  this (default 5 minutes), the coordinator assumes the consumer is dead and
  rebalances - while the consumer is still happily working, which then commits
  offsets for partitions it no longer owns. Fix it by lowering
  `max.poll.records`, moving slow work off the poll thread, or raising the
  interval deliberately.
- **`session.timeout.ms` and `heartbeat.interval.ms`** govern liveness
  detection on the heartbeat thread; keep the heartbeat at roughly a third of
  the session timeout.
- **Stop-the-world rebalances.** The legacy eager assignors revoke every
  partition from every member on each rebalance. Set
  `partition.assignment.strategy` to the **cooperative sticky** assignor so
  only the partitions that actually move are revoked, and a rolling restart
  stops being an outage.
- **Rolling restarts and scaling churn.** Give each instance a stable
  `group.instance.id` (static membership) so a restart within
  `session.timeout.ms` rejoins with the same assignment and triggers no
  rebalance at all.
- **Offsets are the only state that matters.** Commit after processing, not
  before, and commit on partition revocation so the next owner does not reread
  a batch you finished.

```python
from kafka import KafkaConsumer, TopicPartition
from kafka.consumer.subscription_state import ConsumerRebalanceListener
import json, os

consumer = KafkaConsumer(
    bootstrap_servers=os.environ["KAFKA_BOOTSTRAP_SERVERS"].split(","),
    group_id="billing-projector",
    enable_auto_commit=False,          # at-least-once under our control
    auto_offset_reset="earliest",      # "latest" silently skips a backlog
    max_poll_records=200,
    value_deserializer=lambda m: json.loads(m.decode("utf-8")),
)


class CommitOnRevoke(ConsumerRebalanceListener):
    """Commit what we finished before another member takes the partitions."""

    def on_partitions_revoked(self, revoked):
        consumer.commit()

    def on_partitions_assigned(self, assigned):
        pass


consumer.subscribe(["user-events"], listener=CommitOnRevoke())

for message in consumer:
    handle(message.value)          # must be idempotent: see below
    # Commit the next offset to read, i.e. offset + 1.
    consumer.commit({TopicPartition(message.topic, message.partition):
                     message.offset + 1})
```

**Consumer lag** is the operational metric: `end offset - committed offset` per
partition. Alert on lag _trend_, not an absolute number - a growing lag means
the consumer cannot keep up, and a lag that resets to a huge value means
offsets were lost or `auto.offset.reset` fired.

```bash
# Lag per partition for a group, and who owns what.
kafka-consumer-groups.sh --bootstrap-server "$KAFKA_BOOTSTRAP_SERVERS" \
  --describe --group billing-projector

# Topic configuration as the broker sees it.
kafka-topics.sh --bootstrap-server "$KAFKA_BOOTSTRAP_SERVERS" \
  --describe --topic user-events
```

## Delivery semantics

Three regimes, and the configuration that produces each:

| Regime           | Producer                                      | Consumer                                                               | Consequence                |
| ---------------- | --------------------------------------------- | ---------------------------------------------------------------------- | -------------------------- |
| At most once     | `acks=0` or `1`                               | commit before processing                                               | messages can be lost       |
| At least once    | `acks=all`, retries                           | commit after processing                                                | duplicates possible        |
| Effectively once | `acks=all`, idempotent producer, transactions | `isolation.level=read_committed`, offsets committed in the transaction | no duplicates within Kafka |

- **An idempotent producer removes duplicates caused by retries.** The producer
  is assigned a PID and sequences each record per partition, so the broker
  rejects a replay. `enable.idempotence=true` is the default since Kafka 3.0
  and requires `acks=all`, `retries > 0` and
  `max.in.flight.requests.per.connection <= 5`. Setting `acks=1` by hand
  silently disables it.
- **Transactions cover consume-transform-produce.** With a `transactional.id`,
  the producer writes output records _and_ the input offsets in one atomic
  commit, and consumers set `isolation.level=read_committed` to skip aborted
  records. Kafka Streams does this for you with
  `processing.guarantee=exactly_once_v2`.
- **"Exactly once" ends at Kafka's boundary.** If your handler writes to
  Postgres or calls an API, the atomicity does not extend there. Make the
  effect idempotent: a natural idempotency key (`topic-partition-offset`, or
  an event id) with a unique constraint, or an upsert keyed on the entity. This
  is cheaper and more robust than reaching for transactions.
- **Data loss is a configuration choice.** `acks=all` with
  `min.insync.replicas=2` and `unclean.leader.election.enable=false` is the
  durable combination; unclean leader election trades data for availability and
  should be off unless someone has explicitly decided otherwise.
- **Poison messages need a dead-letter topic.** A handler that throws forever
  on one record stalls its whole partition. Catch, publish the record plus the
  error to `<topic>.DLQ`, commit, and move on - then alert on DLQ depth.

## Retention and compaction

Two cleanup policies, with different purposes:

- **`cleanup.policy=delete`** (default) - segments are discarded once they
  exceed `retention.ms` or `retention.bytes`. This is the policy for event
  streams: a window of history, then gone. Retention is enforced per partition
  and only whole closed segments are deleted, so `segment.bytes` and
  `segment.ms` set the granularity.
- **`cleanup.policy=compact`** - the log keeps **at least the latest value per
  key**, forever. This turns a topic into a replayable changelog: a new
  consumer can rebuild the current state of every key from the beginning. A
  record with a `null` value is a **tombstone**, which deletes the key;
  tombstones themselves survive at least `delete.retention.ms` so that every
  consumer has a chance to observe the deletion.
- `cleanup.policy=compact,delete` applies both: latest value per key, but still
  bounded by a retention window.

Compaction mechanics worth knowing: the log cleaner only works on the inactive
portion of the log, so the most recent segment always holds duplicates;
`min.cleanable.dirty.ratio` (default 0.5) decides how much garbage accumulates
before a partition is cleaned, and `min.compaction.lag.ms` can guarantee a
record stays individually readable for some time. **A compacted topic requires
every record to have a key** - a null key is rejected.

```bash
# A changelog topic: latest value per key, tombstones honoured for a day.
kafka-topics.sh --bootstrap-server "$KAFKA_BOOTSTRAP_SERVERS" \
  --create --topic account-state --partitions 12 --replication-factor 3 \
  --config cleanup.policy=compact \
  --config min.cleanable.dirty.ratio=0.3 \
  --config delete.retention.ms=86400000 \
  --config min.insync.replicas=2
```

## Schema and payload evolution

Producers and consumers deploy independently, so the payload contract has to
tolerate skew in both directions. Use a schema registry with Avro, Protobuf or
JSON Schema and set the compatibility mode deliberately: `BACKWARD` (new
consumers read old data - the usual default) versus `FORWARD` (old consumers
read new data, which is what you need when consumers lag behind producers).
In practice: add fields with defaults, never remove or retype a field in place,
and keep the key schema stable because it determines partitioning.

## Resources

- Apache Kafka documentation: https://kafka.apache.org/documentation/
- Producer and consumer configuration reference: https://kafka.apache.org/documentation/#configuration
- Kafka Streams documentation: https://kafka.apache.org/documentation/streams/
- Design and replication internals: https://kafka.apache.org/documentation/#design
- Kafka Improvement Proposals (why a behaviour changed): https://cwiki.apache.org/confluence/display/KAFKA/Kafka+Improvement+Proposals
- Release notes and downloads: https://kafka.apache.org/downloads
- Confluent Platform documentation, including Schema Registry: https://docs.confluent.io/
