# Runbook — CRA reporting for an actively exploited vulnerability

**This starts a 24-hour clock.** Do not read this for the first time during an incident;
it is exercised each quarter against the platform's test endpoint.

## Clocks

| Report                                          | Deadline from awareness                         |
| ----------------------------------------------- | ----------------------------------------------- |
| Early warning to the coordinating CSIRT         | **24 hours**                                    |
| Full notification                               | **72 hours**                                    |
| Final report (actively exploited vulnerability) | 14 days after a mitigating measure is available |
| Final report (severe incident)                  | One month after the 72-hour notification        |

A personal-data breach runs the GDPR 72-hour clock **as well**, to a different authority.
The incident commander decides which clocks this incident starts, in the first 30 minutes.

## Who and where

- Coordinating CSIRT: the Member State of the main establishment (account details in the vault).
- ENISA informed simultaneously via the CRA Single Reporting Platform.
- Account owner: Dinesh Achar. Deputy: Priya Raman.

## Steps

1. Declare a **security** incident, not a reliability one. Preserve evidence before containing.
2. Determine whether the vulnerability is actively exploited. If unclear, assume yes and report.
3. File the early warning from the incident record — timestamps are taken from the record, not typed.
4. Record the submission id on the incident. It is the evidence for obligation `CRA-14-EW`.
