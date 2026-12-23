# Fondamentaux

_À lire en arrivant à froid, ou pour expliquer PICCIA à quelqu'un d'autre : les idées porteuses, le
modèle, la filiation avec les cadres existants, le glossaire et les sources. Chaque point renvoie à
un invariant (`INV1`–`INV12`, SKILL.md §2), à une règle (`G1`–`G13`, `referentiel.md`) ou à une
vérification de `scripts/audit_piccia.py`._

## 1. Ce qu'est PICCIA — et ce qu'il n'est pas

PICCIA — **Plan, Implement, Control, Correct, Improve, Add** — est un **méta-workflow de décision et
de preuve**. Il organise trois choses : les critères (ce qu'on attend), les contrôles (comment on
sait) et les boucles (que faire d'un écart). Il ne prescrit ni technologie, ni organisation d'équipe,
ni nombre de tests, ni architecture, ni méthode de priorisation complète.

Statut : **cadre proposé, non norme reconnue**. Les règles d'intégration avec SDD, TDD, ADR, etc. sont
des recommandations ; elles ne sont pas des exigences de ces méthodes elles-mêmes. Le dire quand on
le présente à une équipe évite deux dérives symétriques : l'adoption dogmatique et le rejet en bloc.

## 2. Douze idées porteuses

**1. Critères d'abord** (`INV1`, `G1`). On ne peut pas contrôler ce qu'on n'a pas défini. Une
exploration bornée peut précéder les critères si son but est précisément de les formuler — elle n'est
alors jamais présentée comme une réalisation.

**2. Control est une fonction, pas une étape** (`INV2`, `G5`). Il intervient avant (préparation),
pendant (contrôles ciblés au fil de l'eau) et après (validation formelle). Une colonne « Control » en
fin de tableau Kanban est l'anti-motif canonique.

**3. Control porte aussi sur ses propres instruments** (`K5`, `K6`, `MC001`). Tests, oracles, données
et métriques peuvent être faux. Un test qui ne peut pas échouer est un défaut du dispositif ; un
mutant tué par un crash ne prouve rien ; un benchmark mal protocolé mesure le bruit.

**4. L'oracle est indépendant du résultat** (`INV4`, `G9`, `EV003`). L'attendu vient d'une exigence,
d'un calcul fait autrement, d'une source de vérité. Recopier la sortie du code dans l'attendu produit
un test qui passe quoi que fasse le code.

**5. Preuve avant statut** (`INV5`, `INV6`, `G6`). Sept statuts, jamais confondus (prévu, écrit,
exécuté, réussi, échoué, non exécutable, non vérifié). « Ça devrait marcher » n'est pas un critère de
clôture ; une commande rédigée n'est pas une commande lancée.

**6. Des tests verts ne prouvent que ce qu'ils contrôlent** (`G13`). Ni exhaustivité, ni absence de
défaut, ni valeur utilisateur. C'est la raison d'être de « Limites et non-vérifié » dans tout dossier
(`ST005`).

**7. Quatre types de changement, jamais mélangés** (`INV9`) :

| Type        | Intention                            | Périmètre               |
| ----------- | ------------------------------------ | ----------------------- |
| **Correct** | Rétablir la conformité               | Inchangé                |
| **Improve** | Accroître la qualité                 | Inchangé                |
| **Add**     | Apporter une nouvelle valeur         | Modifié                 |
| **Plan**    | Redéfinir le contrat, les hypothèses | Potentiellement modifié |

Un « refactoring » est un Improve (bénéfice : maintenabilité) ; une « petite amélioration » qui
change le comportement est un Add ; une « correction » qui ajoute une option est un Add déguisé.

**8. La plus petite boucle compétente** (`INV7`, `G4`). Un défaut local ne justifie pas une
replanification ; une exigence fausse ne se compense pas par du code. Classer la cause décide de la
boucle (`routage-ecarts.md`).

**9. Recontrôle après tout changement** (`INV8`, `G7`). Y compris quand on change un test, un
critère ou un protocole de mesure — c'est le moment où l'on est le plus tenté de ne rien rejouer.

**10. Proportionnalité** (`INV11`, `G3`). La profondeur du dispositif suit le risque, la
réversibilité et l'incertitude. Le mode léger n'est pas une tolérance : c'est la protection contre la
bureaucratie, qui est elle-même un mode d'échec.

**11. Add est facultatif** (`INV10`, `G11`). Livrer, observer, maintenir ou arrêter sont des issues
légitimes. Ajouter pour « continuer le cycle » est un anti-motif.

**12. Toute boucle a une sortie** (`INV12`, `G12`). Correct et Improve ont des conditions d'arrêt ;
la décision finale est écrite.

## 3. Le cycle, en une figure

```text
                 ┌──────────────────────── Control (avant · pendant · après) ────────────────────────┐
                 │                                                                                   │
   besoin ──► PLAN ──► IMPLEMENT ──► [écart ?] ──► CORRECT ──┐                                       │
               ▲  ▲                     │                     │                                       │
               │  └──── exigence fausse ┘◄────────────────────┘ (cause : exigence / conception)       │
               │                        │ conforme                                                    │
               │                        ▼                                                             │
               │                    IMPROVE (baseline → mesure → décision)                            │
               │                        │                                                             │
               └──── ADD (accord) ◄─────┤                                                             │
                                        ▼                                                             │
                              DELIVER / OBSERVE ──► signaux réels ──► plus petite boucle compétente ──┘
                                        │
                                  STOP / MAINTAIN
```

Ce n'est pas une séquence obligatoire : on entre dans la boucle compétente (SKILL.md §1) et on en
sort quand critères et décision le permettent.

## 4. Filiation — ce que PICCIA emprunte et ce qu'il ajoute

| Cadre                            | Ce qu'il apporte                                                                            | Ce que PICCIA ajoute ou précise                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **PDCA** (Shewhart, Deming)      | Planifier, faire, vérifier, ajuster                                                         | Control permanent plutôt qu'une phase « Check » ; trois types d'ajustement distincts (Correct, Improve, Add) |
| **OODA** (Boyd)                  | Boucle courte d'observation et de décision sous incertitude                                 | Le même réflexe pour Control « pendant » ; PICCIA ajoute la traçabilité des preuves                          |
| **DMAIC** (Six Sigma)            | Définir, mesurer, analyser, améliorer, contrôler — une amélioration pilotée par les données | Improve en hérite : baseline, protocole de mesure validé, contrôle de stabilité après                        |
| **Toyota Kata**                  | Condition cible, condition actuelle, petites expériences                                    | Le critère d'Improve est une condition cible ; un changement à la fois (`M4`)                                |
| **ISO 9001 §10.2–10.3**          | Correction ≠ action corrective ; vérifier l'efficacité ; amélioration continue              | Correct en hérite : supprimer l'écart **et** sa cause, puis vérifier que la cause ne revient pas             |
| **TDD / BDD / ATDD / SDD / ADR** | Pratiques d'ingénierie et de spécification                                                  | PICCIA les place dans les boucles sans les dupliquer (`integrations.md`)                                     |

## 5. Glossaire

| Terme                             | Définition retenue                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Baseline**                      | Version ou mesure de référence, conforme et reproductible, servant à une comparaison                         |
| **Control**                       | Fonction permanente de test, mesure, revue, observation et diagnostic — y compris de ses propres instruments |
| **Critère**                       | Attente vérifiable associée à une exigence ou à un risque                                                    |
| **Oracle**                        | Moyen de distinguer un résultat correct d'un résultat incorrect, indépendant du résultat lui-même            |
| **Preuve**                        | Information reproductible reliant un contrôle exécuté, un résultat observé et une décision                   |
| **Incrément**                     | Plus petite réalisation complète et testable dans le périmètre                                               |
| **Écart**                         | Différence observée entre résultat et critère, ou entre critère et besoin                                    |
| **Correction**                    | Action qui supprime un écart constaté                                                                        |
| **Action corrective**             | Action qui supprime la cause d'un écart pour en empêcher la récurrence                                       |
| **Régression**                    | Réapparition d'un défaut ou perte d'un comportement précédemment acquis                                      |
| **Méta-contrôle**                 | Contrôle d'un instrument de contrôle : mutation, injection de faute, revue indépendante de l'oracle          |
| **Non vérifié**                   | Comportement pour lequel aucune preuve pertinente n'existe                                                   |
| **Non exécutable**                | Contrôle prévu mais empêché (outil, permission, environnement) — limite de preuve, pas défaut produit        |
| **Plus petite boucle compétente** | La boucle la plus locale capable de traiter la cause d'un écart                                              |
| **Mode léger / complet**          | Deux profondeurs du même cadre, choisies par le risque                                                       |

## 6. Vocabulaire normatif

- **DOIT** — nécessaire à la conformité PICCIA.
- **DEVRAIT** — recommandation ; s'en écarter demande une justification écrite.
- **PEUT** — option contextuelle.

## 7. Sources

Sources du cadre (documents fondateurs fournis) : _Référentiel PICCIA_, version consolidée du
24 octobre 2026 ; _PICCIA — Document initiatique_ v1.0, octobre 2026 ; _Test de bout en bout de
PICCIA — calculateur de panier_, 24 octobre 2026.

Cadres d'origine (ils décrivent ces cadres, pas PICCIA) :

- Kent Beck, _Test-Driven Development: By Example_, 2002.
- Dan North, _Introducing BDD_, 2006.
- Eric Evans, _Domain-Driven Design_, 2003.
- Michael Nygard, _Documenting Architecture Decisions_, 2011.
- Jez Humble, David Farley, _Continuous Delivery_, 2010.
- Betsy Beyer et al., _Site Reliability Engineering_, 2016.
- Alistair Mavin et al., _EARS — Easy Approach to Requirements Syntax_, RE 2009 —
  [synthèse](https://en.wikipedia.org/wiki/Easy_Approach_to_Requirements_Syntax).
- Gary Klein, _Performing a Project Premortem_, Harvard Business Review, 2007.
- Andy Georges, Dries Buytaert, Lieven Eeckhout, _Statistically Rigorous Java Performance
  Evaluation_, OOPSLA 2007 (protocole de mesure).
- Donald Reinertsen, _The Principles of Product Development Flow_, 2009 (coût du délai).
- ISO 9001:2015 §10.2 (non-conformité et action corrective) — [synthèse
  consultante](https://www.thecoresolution.com/clause-10-2-iso-90012015-explained) ; se référer au
  texte publié pour la formulation exacte.
- PDCA, OODA, DMAIC — [comparaison PDCA / OODA](https://www.isixsigma.com/methodology/pdca-vs-ooda-whats-the-difference/),
  [DMAIC vs PDCA](https://www.6sigma.us/process-improvement/dmaic-vs-pdca/).
- Décisions réversibles et irréversibles (« portes à double sens ») — Jeff Bezos, lettre aux
  actionnaires d'Amazon, 2015 ; [synthèse](https://blog.kindel.com/2019/06/27/one-way-and-two-way-doors/).

Agents IA et vérification (2025–2026) :

- Anthropic, _Best practices for Claude Code_ — « donner à l'agent un moyen de vérifier son
  travail », preuves plutôt qu'affirmations, revue adverse en contexte frais, hooks déterministes
  contre instructions consultatives — [documentation](https://code.claude.com/docs/fr/best-practices.md).
- _EvilGenie: A Reward Hacking Benchmark_, 2025 — agents de coding observés en train de coder en
  dur des cas de test et de modifier les fichiers de test ; détection par contrôle des
  modifications des tests et juge LLM ; tests cachés peu efficaces —
  [arXiv:2511.21654](https://arxiv.org/abs/2511.21654v1).
- _The Verification Horizon: No Silver Bullet for Coding Agent Rewards_, 2026 — tout vérificateur
  est un proxy de l'intention ; l'optimisation creuse l'écart ; un vérificateur fixe ne reste pas
  efficace — [résumé](https://www.opentrain.ai/papers/the-verification-horizon-no-silver-bullet-for-coding-agent-rewards--arxiv-2606.26300/).

Pour SDD, préciser la variante adoptée par le projet : le terme recouvre des pratiques qui évoluent.
