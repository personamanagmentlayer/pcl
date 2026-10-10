# France

Reference material for the `eu-cyber-regulation-expert` skill. See [SKILL.md](../SKILL.md).

> **Not legal advice — and highly time-sensitive.** Status checked on **2026-10-08**. The
> French NIS2 transposition is not law; its parliamentary calendar has slipped repeatedly.
> Always re-check the sources in section 2 before telling anyone what is binding in France.

## 1. The _Projet de loi Résilience_

_Projet de loi relatif à la résilience des infrastructures critiques et au renforcement de
la cybersécurité_ — one bill transposing three directives: CER (critical entities,
2022/2557), **NIS2** (2022/2555) and the DORA amending directive (2022/2556).

| Date             | Step                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 15 Oct 2024      | Bill tabled in the Senate (n° 33); accelerated procedure engaged                                                                                                                         |
| 4 Mar 2025       | Senate special committee text (n° 394)                                                                                                                                                   |
| **12 Mar 2025**  | **Adopted by the Senate** at first reading (T.A. n° 78)                                                                                                                                  |
| 13 Mar 2025      | Transmitted to the Assemblée nationale (n° 1112)                                                                                                                                         |
| 7 May 2025       | (EU) Commission reasoned opinion to France for failure to transpose NIS2                                                                                                                 |
| 10 Sep 2025      | AN special committee adopts its text (n° 1779-A0; 505 amendments tabled)                                                                                                                 |
| 8 Jul 2026       | (EU) Commission refers France — with Ireland, Spain and the Netherlands — to the CJEU, seeking financial penalties (per press reports; verify on the Commission's infringement database) |
| 7 and 9 Oct 2026 | AN public sittings scheduled…                                                                                                                                                            |
| **6 Oct 2026**   | …**withdrawn** from the agenda by the conférence des présidents; **no new date**; rapporteur hoped for 2–3 weeks; next conférence des présidents 13 Oct 2026                             |

Remaining path once debated: AN vote → joint committee (CMP, accelerated procedure) →
final votes → possible Conseil constitutionnel referral → promulgation and publication in
the JORF → **décrets and arrêtés** (scope lists, registration, the security référentiel,
reporting procedures, transition periods). Practical obligations will depend heavily on
those implementing texts.

## 2. How to Check the Current Status

| Source                                                                                                     | What it tells you                                                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [Assemblée nationale dossier législatif](https://www.assemblee-nationale.fr/dyn/17/dossiers/DLR5L17N50731) | Readings, committee texts, sitting dates, adopted texts            |
| AN _conférence des présidents_ — weekly _relevé de conclusions_                                            | Agenda changes (this is where the 6 Oct 2026 withdrawal appeared)  |
| Senate dossier for projet de loi n° 33 (2024-2025)                                                         | Senate readings, CMP                                               |
| [Légifrance](https://www.legifrance.gouv.fr/) — JORF                                                       | Promulgated law and décrets; nothing is binding before publication |
| [ANSSI — directive NIS 2](https://cyber.gouv.fr/la-directive-nis-2)                                        | ANSSI's reading, ReCyF, registration guidance                      |
| [Commission — NIS2 transposition](https://digital-strategy.ec.europa.eu/en/policies/nis-transposition)     | Infringement steps per Member State                                |

When answering a user: state the date of your check, the last confirmed step, and tell
them to verify before relying on it.

## 3. What Applies in France Today (2026-10)

| Regime                                                  | Status in France                                          | Authority                                                                                                                        |
| ------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| NIS1 — loi n° 2018-133 (OSE, digital service providers) | Still in force until replaced                             | ANSSI                                                                                                                            |
| LPM / SAIV — opérateurs d'importance vitale (OIV)       | In force (Code de la défense)                             | ANSSI, SGDSN, ministries                                                                                                         |
| NIS2                                                    | **Not transposed** — national obligations not yet binding | ANSSI (expected)                                                                                                                 |
| DORA (regulation)                                       | **Directly applicable** since 17 Jan 2025                 | ACPR (banks, insurers, payment and e-money institutions), AMF (market entities), Banque de France                                |
| CRA (regulation)                                        | Directly applicable; **reporting since 11 Sep 2026**      | ENISA SRP → coordinating CSIRT (check ENISA's list; CERT-FR expected); French market surveillance authority — verify designation |
| AI Act (regulation, as amended by 2026/1744)            | Directly applicable per its timeline                      | Verify the French designations of market surveillance authorities                                                                |
| GDPR (regulation)                                       | Directly applicable                                       | CNIL (breach notification via CNIL online service)                                                                               |

## 4. ANSSI ReCyF (Référentiel Cyber France)

- Published **17 March 2026** as a **working document** (file name indicates v2.5); ANSSI
  states no final version will be issued before the transposition texts and a
  consultation.
- It lists recommended measures to meet the NIS2 security objectives. It is not mandatory
  by default, but applying it is intended to be something an entity can rely on during an
  ANSSI inspection.
- A lighter baseline drawn from ReCyF, for the least mature entities ("Cyber Départ"
  programme), was announced for MesServicesCyber.
- Practical use now: run a ReCyF gap analysis alongside the ISO 27001:2022 mapping in
  SKILL.md; keep the mapping table versioned because ReCyF will change.

## 5. MesServicesCyber, Registration and Eligibility

- **MesServicesCyber** (messervices.cyber.gouv.fr) hosts ANSSI's NIS2 services, including
  the **MonEspaceNIS2** eligibility simulator and a **voluntary pre-registration** — open,
  as of March 2026, to companies only. Pre-registering does not create obligations; it
  eases formal registration once the law applies.
- Expect formal registration to be required within a deadline set by décret after
  promulgation; prepare the data now (legal entities, SIREN, sectors, size figures at
  group level, contacts, IP ranges/domains for digital infrastructure).

## 6. CERT-FR and Incident Reporting Today

- **CERT-FR** is the national CSIRT (24/7: cert-fr.cossi@ssi.gouv.fr, +33 1 71 75 84 68, as
  listed by the Commission). Until NIS2 is transposed, OSE and OIV report under their
  existing regimes; other entities may report voluntarily.
- For CRA reports, use the **ENISA Single Reporting Platform**, not an ANSSI form: the SRP
  routes the notification to the coordinating CSIRT of the Member State of main
  establishment.
- DORA major incidents go to the **ACPR or AMF** under their DORA reporting channel.
- Personal data breaches go to the **CNIL** within 72 h.
- Victims (especially SMEs) can also get assistance via cybermalveillance.gouv.fr and the
  17Cyber service; that is assistance, not regulatory notification.

## 7. What a French Entity Should Do Now

1. **Scope**: run the NIS2 tree in SKILL.md per legal entity with group-level size
   figures; use MonEspaceNIS2 to cross-check; record the decision and date.
2. **Gap analysis** against ReCyF (working version) and Impl. Reg. 2024/2690 if you are a
   digital provider — that regulation is directly applicable to such providers once they
   are in scope, and it is the most detailed statement of the measures available today.
3. **Governance**: board approval of the security policy set and a training session for
   the management body — required under NIS2 Art. 20 and cheap to do early.
4. **Reporting runbook**: 24 h / 72 h / 1 month with CERT-FR/ANSSI placeholders, plus the
   CRA (SRP), DORA (ACPR/AMF) and CNIL routes that already apply.
5. **Pre-register** on MesServicesCyber if you are a company.
6. **Track the bill weekly** (section 2) and diff the final text against the AN committee
   version (n° 1779-A0) when adopted.

## 8. Vocabulary

| French                                           | English / meaning                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| Entité essentielle (EE) / entité importante (EI) | Essential / important entity                                              |
| ReCyF — Référentiel Cyber France                 | ANSSI's NIS2 measures framework                                           |
| OIV / SIIV                                       | Operator of vital importance / its vital information systems (LPM regime) |
| OSE                                              | Operator of essential services (NIS1)                                     |
| ACPR / AMF                                       | Prudential / market supervisors (DORA competent authorities)              |
| SGDSN                                            | Secretariat-General for National Defence and Security (CER, SAIV)         |
| Promulgation / JORF                              | Signature of the law / Official Journal of the French Republic            |
| Décret d'application                             | Implementing decree — where scope details and deadlines will sit          |
