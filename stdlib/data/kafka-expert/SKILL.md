---
name: kafka-expert
version: 1.1.0
description: >-
  Expert-level Apache Kafka, event streaming, Kafka Streams, and distributed messaging. Use
  when the user mentions streaming, messaging, event driven, or Kafka Streams.
category: data
license: Apache-2.0
tags: [kafka, streaming, messaging, event-driven, kafka-streams]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(kafka:*)
---

# Apache Kafka Expert

Expert guidance for Apache Kafka, event streaming, Kafka Streams, and building event-driven architectures.

## Core Concepts

- Topics, partitions, and offsets
- Producers and consumers
- Consumer groups
- Kafka Streams
- Kafka Connect
- Exactly-once semantics

## Producer

```python
from kafka import KafkaProducer
import json

producer = KafkaProducer(
    bootstrap_servers=['localhost:9092'],
    value_serializer=lambda v: json.dumps(v).encode('utf-8'),
    acks='all',  # Wait for all replicas
    retries=3
)

# Send message
future = producer.send('user-events', {
    'user_id': '123',
    'event': 'login',
    'timestamp': '2024-01-01T00:00:00Z'
})

# Wait for acknowledgment
record_metadata = future.get(timeout=10)
print(f"Topic: {record_metadata.topic}, Partition: {record_metadata.partition}")

producer.flush()
producer.close()
```

## Consumer

```python
from kafka import KafkaConsumer

consumer = KafkaConsumer(
    'user-events',
    bootstrap_servers=['localhost:9092'],
    group_id='my-group',
    auto_offset_reset='earliest',
    enable_auto_commit=False,
    value_deserializer=lambda m: json.loads(m.decode('utf-8'))
)

for message in consumer:
    print(f"Received: {message.value}")

    # Process message
    process_event(message.value)

    # Manual commit
    consumer.commit()
```

## Kafka Streams

```java
Properties props = new Properties();
props.put(StreamsConfig.APPLICATION_ID_CONFIG, "streams-app");
props.put(StreamsConfig.BOOTSTRAP_SERVERS_CONFIG, "localhost:9092");

StreamsBuilder builder = new StreamsBuilder();

KStream<String, String> source = builder.stream("input-topic");

// Transform and filter
KStream<String, String> transformed = source
    .filter((key, value) -> value.length() > 10)
    .mapValues(value -> value.toUpperCase());

transformed.to("output-topic");

KafkaStreams streams = new KafkaStreams(builder.build(), props);
streams.start();
```

## Best Practices

- Use appropriate partition keys
- Monitor consumer lag
- Implement idempotent producers
- Use consumer groups for scaling
- Set proper retention policies
- Handle rebalancing gracefully
- Monitor cluster metrics

## Anti-Patterns

- **A single-partition topic.** The partition count is the ceiling on a
  consumer group's parallelism, and it cannot be reduced. Size it for the
  throughput and the consumer count you expect, knowing that _adding_
  partitions later rehashes keys to different partitions and breaks per-key
  ordering across the change.
- **A key chosen without thinking about ordering.** Ordering holds per
  partition only. Key on the entity whose history must stay ordered (account,
  device, aggregate id); a `null` key gives up ordering entirely, a timestamp
  key creates one hot partition, and a three-value enum leaves most partitions
  idle.
- **`acks=1`, or `acks=all` with `min.insync.replicas=1`.** Both acknowledge a
  write that a single broker failure can erase. Use `acks=all` with
  `replication.factor=3`, `min.insync.replicas=2` and
  `unclean.leader.election.enable=false`. Note that setting `acks=1` by hand
  also silently disables the idempotent producer.
- **Retry duplicates treated as unavoidable.** Set `enable.idempotence=true`
  (the default since Kafka 3.0) so a producer retry cannot append the record
  twice, and keep `max.in.flight.requests.per.connection` at 5 or below.
- **"Exactly once" assumed to cover the database.** Kafka transactions make
  consume-transform-produce atomic _within Kafka_; a write to Postgres or an
  outbound API call is outside it. Make the effect idempotent with a natural
  key (`topic-partition-offset`, or an event id) and a unique constraint.
- **Auto-commit with slow processing.** `enable.auto.commit=true` commits
  offsets on a timer whether the work finished or not, so a crash silently
  loses records. Commit manually after processing, and commit on partition
  revocation so the next owner does not reread a finished batch.
- **Exceeding `max.poll.interval.ms`.** If a batch takes longer than the
  interval, the coordinator declares the consumer dead and rebalances while it
  is still working - and the offsets it then commits belong to partitions it no
  longer owns. Lower `max.poll.records`, move slow work off the poll thread, or
  raise the interval on purpose.
- **Default eager rebalancing on a service you restart often.** The legacy
  assignors revoke every partition from every member on each rebalance. Use the
  cooperative sticky assignor, and give each instance a stable
  `group.instance.id` so a rolling restart triggers no rebalance at all.
- **No dead-letter path.** One record that always throws stalls its whole
  partition forever. Catch, publish the record and the error to `<topic>.DLQ`,
  commit, continue - and alert on DLQ depth.
- **Consumer lag unmonitored.** Lag per partition is the health signal. Alert on
  its trend; a sudden jump also means offsets were lost and
  `auto.offset.reset` fired - `latest` silently skips a backlog, `earliest`
  silently reprocesses one.
- **Retention left at the default for a changelog.** A topic that must stay
  replayable per key needs `cleanup.policy=compact` (with keys on every record
  and tombstones for deletions); an event stream needs
  `retention.ms`/`retention.bytes` sized against disk. Choosing neither is how
  a broker fills up.
- **Giant messages through the broker.** Raising `max.message.bytes` to carry
  multi-megabyte payloads hurts replication and page cache. Put the blob in
  object storage and publish a reference.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Streaming Model](references/STREAMING_MODEL.md) - partitions, keys and what
  ordering actually guarantees; consumer groups, rebalancing and the timeouts
  that cause it; the three delivery regimes and the exact configuration for
  each; retention versus log compaction; schema evolution.

## Resources

- Apache Kafka documentation: https://kafka.apache.org/documentation/
- Configuration reference, broker, producer and consumer: https://kafka.apache.org/documentation/#configuration
- Kafka Streams: https://kafka.apache.org/documentation/streams/
- Design and replication internals: https://kafka.apache.org/documentation/#design
- Kafka Improvement Proposals: https://cwiki.apache.org/confluence/display/KAFKA/Kafka+Improvement+Proposals
- Release notes and downloads: https://kafka.apache.org/downloads
- Confluent Platform documentation, including Schema Registry: https://docs.confluent.io/
