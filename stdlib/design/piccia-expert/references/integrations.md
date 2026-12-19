# Intégrations avec les cadres existants

_PICCIA ne remplace aucun de ces cadres : il fournit l'orchestration des critères, contrôles et
décisions dans laquelle chacun joue son rôle. Les règles ci-dessous sont des recommandations
d'intégration, pas des exigences de ces méthodes elles-mêmes._

> **SDD conserve le contrat, BDD décrit les exemples, TDD guide le code, ADR conserve les
> décisions — PICCIA organise les critères, les contrôles permanents et les boucles d'évolution.**

## 1. Carte générale

| Cadre                      | Apport principal                                             | Place dans PICCIA                          |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------ |
| SDD                        | Source de vérité et intention                                | Plan ; mises à jour du contrat             |
| BDD                        | Exemples métier exécutables                                  | Plan ; Control d'acceptation               |
| ATDD                       | Critères d'acceptation avant développement                   | Plan ; préparation de Control              |
| TDD                        | Microcycle test – code – refactoring                         | Implement, Correct, Improve                |
| ADR                        | Mémoire des décisions architecturales                        | Plan, Improve, Add ; réexamen              |
| DDD                        | Modèle du domaine, langage partagé, contextes                | Plan, spec, oracles ; bornage du périmètre |
| Agile / Scrum / Kanban     | Cadence et gestion du flux                                   | Contenant organisationnel                  |
| XP                         | Pratiques d'ingénierie                                       | Implement et Control                       |
| Lean                       | Valeur et réduction du gaspillage                            | Improve, Add, Stop                         |
| PDCA / OODA / DMAIC / Kata | Apprentissage cyclique, amélioration pilotée par les données | Parents conceptuels ; Improve              |
| CI/CD                      | Exécution automatisée, livraison                             | Control et Deliver                         |
| DevOps                     | Collaboration, feedback d'exploitation                       | Control continu et Observe                 |
| SRE                        | Fiabilité mesurée, SLO, error budget                         | Critères, Control, Observe                 |
| ISO 9001                   | Non-conformité, action corrective, amélioration continue     | Correct, Improve, gouvernance              |

## 2. SDD — Spec-Driven Development

La spec est la source de vérité : intention, exigences, contraintes, critères d'acceptation.
Préciser la variante de SDD adoptée par le projet ; le terme recouvre des pratiques différentes.

- La spec est **l'entrée de Plan** ; la matrice de critères s'en dérive avec les risques.
- Pendant Implement et Control, vérifier la conformité **à la spec**.
- Code non conforme → **Correct**. Spec incomplète ou fausse → **Plan** et révision de la spec.
- Add retenu → **modifier d'abord la source de vérité**, puis replanifier.
- Ne jamais laisser code et spec diverger sans décision écrite ; une spec vivante se versionne avec
  les exemples et les contrôles.
- **Limite** : une spec précise ne prouve pas qu'elle décrit la bonne valeur. Deliver / Observe
  reste nécessaire.

Pour un agent, la spec la plus utile est autonome : elle nomme fichiers et interfaces, énonce le
non-périmètre et **se termine par une vérification de bout en bout** qui prouve que la
fonctionnalité marche.

## 3. BDD et ATDD

BDD utilise des exemples métier (Étant donné / Quand / Alors) pour construire une compréhension
partagée. Dans PICCIA :

- en Plan, les exemples **lèvent les ambiguïtés** — privilégier les exemples **discriminants**,
  ceux qui séparent deux lectures plausibles de la règle ;
- les exemples significatifs deviennent des critères d'acceptation ;
- en Control, exécuter les scénarios adaptés ;
- scénario faux → corriger le scénario ou la spec, **sans affaiblir le besoin** ;
- comportement réel qui remet en cause la valeur → Plan.

Ne pas écrire un scénario par ligne de code ; un scénario exprime une règle du domaine, pas une
suite de clics. ATDD rapproche les critères du début du travail : il s'intègre naturellement à Plan.
BDD et ATDD se recouvrent ; éviter les débats terminologiques sans effet. Gabarit :
`assets/scenarios.template.feature`.

## 4. TDD

| Phase TDD    | Correspondance PICCIA                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| **Red**      | Traduire un critère en test qui échoue **pour la bonne raison** (Control avant) |
| **Green**    | Code minimal qui satisfait le test (Implement)                                  |
| **Refactor** | Structure améliorée sans changer le comportement, sous contrôle (Improve)       |

- **Implement** : TDD guide l'incrément ; vérifier que les tests proviennent des critères, pas de la
  structure du code.
- **Correct** : test de reproduction d'abord, rouge constaté, puis correction et recontrôle.
- **Improve** : le refactoring TDD est un Improve (bénéfice : maintenabilité). Pour la performance,
  ajouter baseline et protocole : un test unitaire vert ne prouve pas un gain.
- **Limite** : TDD ne couvre pas nécessairement l'acceptation métier, l'intégration, la sécurité,
  l'équité ou la valeur. Ces risques exigent d'autres contrôles.

## 5. ADR

Une ADR conserve contexte, options, décision et conséquences. La créer quand la décision est
structurante, coûteuse à reverser, transverse, durable ou sujette à réexamen — **pas** pour chaque
correction.

Cycle : Plan identifie le besoin et les critères de choix → ADR proposée puis acceptée par le rôle
compétent → Implement applique → Control vérifie conformité **et conséquences** → Improve ou Add peut
exiger une nouvelle ADR → si la décision change, une nouvelle ADR **supersède** l'ancienne.

Une ADR n'est **pas** une preuve de conformité : y lier les critères, contrôles et signaux qui
permettront de réexaminer la décision. Gabarit : `assets/ADR.template.md`.

## 6. DDD et architecture

- Le langage du domaine sert dans Plan, la spec et les scénarios ; un terme ambigu entre deux
  contextes est une ambiguïté de Plan.
- Les invariants métier deviennent des critères **et** des tests de propriétés.
- Les contextes bornés limitent le périmètre et aident à choisir la plus petite boucle.
- Architecture hexagonale, en couches, Clean : elles guident Implement et Improve. PICCIA n'en
  privilégie aucune ; il exige critères, contrôles et traçabilité des compromis.

## 7. Agile, Scrum, Kanban, XP

- **Scrum** : une user story fournit l'objectif, ses critères d'acceptation alimentent Plan, la
  Definition of Done intègre les preuves. **Fin de sprint ≠ conformité** : le statut dépend des
  preuves.
- **Kanban** : pas de colonne « Control » uniquement finale ; des politiques explicites qui imposent
  des contrôles dans chaque colonne, et des limites de travail en cours.
- **XP** : TDD, intégration continue, petites livraisons, refactoring et revue collective renforcent
  Implement et Control. PICCIA ajoute la séparation des types de changement et le routage des écarts.

## 8. Lean, PDCA, OODA, DMAIC, Toyota Kata

- **PDCA** est le parent conceptuel ; PICCIA détaille les types de décision et rend Control
  permanent.
- **OODA** : la discipline « observer – orienter » est celle de Control « pendant » sous incertitude.
- **DMAIC** : son « Measure / Analyze » est le protocole d'Improve ; son « Control » final
  (stabiliser le gain) correspond au recontrôle et à l'observation après Improve.
- **Toyota Kata** : la condition cible est le critère d'Improve ; les petites expériences sont la
  règle « un changement à la fois » (M4).
- **Lean** aide à évaluer la valeur d'un Add, à retirer les contrôles sans valeur, à éliminer
  attentes et reprises, à arrêter les améliorations marginales. Ne **pas** transformer la chasse au
  gaspillage en suppression de contrôles critiques.
- **Coût du délai** (Reinertsen) : pour arbitrer plusieurs Add concurrents, comparer valeur perdue
  par unité de temps rapportée à la durée — en gardant la réversibilité comme axe de premier rang.

## 9. CI/CD, DevOps, Documentation as Code

- Faire correspondre les critères aux étapes du pipeline ; conserver rapports et versions (preuves
  de niveau 4–5).
- Distinguer **succès technique, capacité de livraison et valeur réelle**.
- Feature flags, canary, rollback réduisent le risque ; ils ne sont **pas** des preuves fonctionnelles.
- Un incident entre dans Correct ; une cause structurelle exige Plan ou une ADR.
- Versionner spec, critères, scénarios, ADR et preuves avec le code ; éviter de dupliquer une règle
  dans plusieurs artefacts sans source de vérité.
- `scripts/audit_piccia.py` s'exécute en CI (`--fail-on error`, sortie `--json`).

## 10. SRE et observabilité

- SLI / SLO et error budgets deviennent critères de Plan, portes de Control et signaux d'Observe.
- Définir les indicateurs **avant** l'optimisation ; mesurer dans des conditions explicites.
- Dégradation locale → Correct ; objectif mal conçu → Plan.
- Ne pas optimiser un SLI au détriment du résultat utilisateur.
- Logs, métriques et traces soutiennent le diagnostic ; leur présence ne prouve pas qu'ils sont
  exploitables : **tester aussi les alertes et les tableaux de bord** (injection de faute).

## 11. ISO 9001 et systèmes qualité

- §10.2 → Correct : traiter la non-conformité (correction), en chercher la cause, agir sur la cause
  (action corrective), **vérifier l'efficacité**, documenter. `routage-ecarts.md` §3.
- ISO 9001 §10.3 → Improve : amélioration continue fondée sur des données.
- Le dossier PICCIA (`assets/PICCIA-DOSSIER.template.md`) peut servir d'enregistrement de
  non-conformité et d'action corrective dans un système qualité existant — Règle 0 : s'aligner sur le
  formulaire du système qualité s'il existe.

## 12. Combinaisons recommandées

| Situation                 | Enchaînement                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Développement par la spec | SDD → Plan ↔ BDD → Implement / TDD → Control → Correct ou Improve → Add si nouveau besoin                                     |
| Correction de bug         | Reproduction → critère de correction → test de régression (TDD) → Correct → Control → Deliver / Observe                       |
| Décision architecturale   | Plan → options et ADR → pilote (Implement) → Control des conséquences → Observe → ADR de supersession si besoin               |
| Optimisation              | Baseline conforme → critère de bénéfice → validation du protocole → Improve / TDD → mesure avant/après → décision             |
| Ajout de fonctionnalité   | Signal de valeur → Add autorisé → mise à jour de la spec / Plan → scénarios BDD → Implement / TDD → Control complet → Observe |
| Incident de production    | Correct (rétablir) → Control → analyse causale → action corrective (Plan / ADR si structurelle) → Observe                     |
