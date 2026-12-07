---
name: piccia-expert
version: 1.0.0
category: design
description: >-
  Conduit et audite un travail avec PICCIA (Plan, Implement, Control, Correct, Improve, Add) :
  critères vérifiables et oracle indépendant avant toute réalisation, Control permanent avant /
  pendant / après (y compris sur tests et métriques), routage de chaque écart vers la plus petite
  boucle compétente, séparation Correct / Improve / Add, recontrôle après tout changement, sortie
  explicite. Mode léger ou complet selon le risque, dossier de preuve audité par un harnais
  exécutable, protocole anti-preuve-synthétique et hooks pour agents IA, intégrations SDD, BDD,
  TDD, ADR, Lean/PDCA, CI/CD, SRE, ISO 9001. Logiciel comme projets de vie (budget, apprentissage,
  déménagement, travaux). Utiliser quand l'utilisateur dit PICCIA, veut structurer un projet, un
  bug, un refactoring, une optimisation, un ajout, une livraison ou une Definition of Done avec
  critères et preuves, ou quand un agent doit prouver qu'une tâche est finie sans étendre le
  périmètre (acceptance criteria, evidence, verification loop, scope creep).
license: Apache-2.0
tags:
  [
    piccia,
    methodology,
    verification,
    acceptance-criteria,
    evidence,
    test-oracle,
    continuous-control,
    corrective-action,
    continuous-improvement,
    scope-control,
    definition-of-done,
    pdca,
    ai-agents,
    project-management,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(python:*, python3:*, pytest:*, git:*)
dependencies: []
author: pcl-stdlib
---

# PICCIA Expert

Presque tout ce qui rate dans un projet rate de l'une de quatre manières : on commence avant de
savoir ce qu'on attend, on ne contrôle qu'à la fin, on mélange réparer, améliorer et ajouter, et on
prend un succès technique pour une valeur réelle. PICCIA existe contre ces quatre échecs, et rien
d'autre.

> **Pas d'implémentation sans critères essentiels, pas de critère sans moyen de contrôle, pas
> d'étape terminée sans preuve adaptée.**

PICCIA n'est **pas une norme établie** : c'est un cadre proposé, qui orchestre des pratiques
existantes (TDD, BDD, ADR, PDCA, SRE…) sans les remplacer. Le présenter comme tel, l'adapter au
risque, et ne jamais le transformer en bureaucratie : **le mode léger et la proportionnalité sont des
règles de sécurité du processus lui-même**.

## Règle 0 — l'existant décide de la forme

Si le projet a déjà une spec, un tracker, une Definition of Done, une convention d'ADR ou un
emplacement pour les preuves, **PICCIA s'y loge** : la matrice de critères vit dans la spec existante,
le journal dans la PR, les décisions dans les ADR existantes. Ne créer `PICCIA.md` que lorsqu'aucun
artefact ne tient ce rôle. Deux sources de vérité pour la même règle sont pires qu'une source
imparfaite.

Deux choses priment sur la Règle 0, parce que ce sont des défauts et non des conventions :

- **un statut sans preuve** (« testé », « validé », « ça marche ») — ce n'est pas un style, c'est une
  affirmation non vérifiée ; la requalifier en « prévu » ou « non vérifié » ;
- **un oracle recopié du résultat** — un attendu obtenu en exécutant le code testé ne teste rien.

## 1. Choisir le mode et la boucle d'entrée

| Mode        | Quand                                                                            | Produire au minimum                                                                                                             |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Léger**   | Risque faible, réversible, périmètre évident — « le diff tient en une phrase »   | Objectif · critère(s) · contrôle **réellement exécuté** · résultat et limites · décision                                        |
| **Complet** | Multi-étapes, risque notable, optimisation, ajout, livraison, traçabilité exigée | Léger + périmètre / non-périmètre · matrice · journal de contrôle · baseline · registre des changements · signaux d'observation |

Le risque se classe sur **impact × probabilité × détectabilité × réversibilité**, jamais sur la taille
du diff (une ligne d'arrondi dans un calcul financier est à risque élevé). Une décision « porte à
sens unique » (irréversible ou coûteuse à défaire) monte d'un cran. `references/risque.md` a la
grille, les profils faible / moyen / élevé et les contrôles minimaux de chacun.

| Situation                              | Entrée                                           |
| -------------------------------------- | ------------------------------------------------ |
| Nouveau travail, exigences floues      | **Plan**                                         |
| Bug local, critères connus             | **Correct** — après reproduction et plan minimal |
| Exigence ou conception fausse          | **Plan** (jamais un correctif local)             |
| Test, oracle ou protocole faux         | **Correct du dispositif de Control**             |
| Optimisation sans changement de besoin | **Improve** depuis une baseline conforme         |
| Nouveau besoin, extension              | **Add** → accord → **Plan**                      |
| Rien d'utile à ajouter                 | **Deliver / Observe** ou **Stop / Maintain**     |

La boucle n'oblige pas à parcourir toutes les étapes : on entre dans la boucle compétente et on en
sort quand les critères et la décision le permettent.

## 2. Les invariants

|           | Invariant                                                                                                                    | Vérifié par               |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **INV1**  | Les critères essentiels existent avant Implement. Une exploration bornée peut les précéder, jamais être livrée.              | `ST004`, procédure §3     |
| **INV2**  | Control s'exerce avant, pendant et après chaque étape — y compris sur tests, données, oracles, métriques.                    | `LP011`, `ST008`          |
| **INV3**  | Chaque critère a un moyen de contrôle.                                                                                       | `CR001`                   |
| **INV4**  | L'attendu vient des exigences ou d'une source de vérité, jamais du résultat produit.                                         | `CR002`, `EV003`          |
| **INV5**  | Sept statuts, jamais confondus : prévu · écrit · exécuté · réussi · échoué · non exécutable · non vérifié.                   | `CR006`, `EV001`, `EV005` |
| **INV6**  | Aucune exécution inventée : une commande rédigée n'est pas une commande lancée.                                              | `EV002`, `EV006`          |
| **INV7**  | Plus petite boucle compétente : pas de replanification pour un défaut local, pas de code pour compenser une exigence fausse. | `LP002`                   |
| **INV8**  | Recontrôle après tout changement — du produit, du plan, des tests ou des instruments.                                        | `LP009`                   |
| **INV9**  | Correct, Improve et Add sont séparés, chacun avec sa justification.                                                          | `LP010`, `LP001`–`LP008`  |
| **INV10** | Add est facultatif ; tout ajout non demandé exige un accord explicite.                                                       | `LP007`, `LP008`          |
| **INV11** | Le dispositif est proportionné au risque ; un contrôle sans lien avec un risque est du gaspillage.                           | `MC001`, `MC002`, revue   |
| **INV12** | Toute itération a une sortie : livrer, observer, maintenir, arrêter ou replanifier.                                          | `ST006`, `DC001`–`DC003`  |

**INV4 et INV6 sont ceux qui comptent le plus et qui sont violés le plus.** Un attendu recopié du
résultat passe quoi que fasse le code ; un « tests OK » non exécuté fabrique de la confiance. Les deux
produisent un dossier impeccable et un produit faux.

Les règles détaillées (G1–G13 générales, P/I/K/C/M/A/D par étape, DOIT / DEVRAIT / PEUT) sont dans
`references/referentiel.md`.

## 3. Plan

1. **Lire avant d'écrire** : contexte, artefacts, conventions, contraintes, permissions, baseline.
2. **Objectif observable** et bénéficiaires ; **périmètre** et **non-périmètre** (c'est le
   non-périmètre qui empêche Correct et Improve de devenir des Add clandestins).
3. **Critères vérifiables** dans la matrice `ID | exigence | critère | contrôle | oracle | risque |
statut | preuve`. Un critère se lit comme une condition observable : _« Quand X, le système
   produit Y »_, _« Si E, alors refus typé sans effet de bord »_, _« ≤ 5 h par semaine »_. Un adjectif
   sans seuil (« rapide », « intuitif », « robuste ») n'est pas un critère (`CR004`).
4. **Cas nominaux, limites, erreurs, invariants, attributs de qualité** pertinents — la taxonomie
   (fonctionnel, interface, données, compatibilité, sécurité, fiabilité, performance, équité,
   utilisabilité, maintenabilité, observabilité, arrêt) sert de liste de vérification, pas de quota.
5. **Baseline** si une comparaison viendra ; **critères d'arrêt** (budget, seuil, gain marginal).
6. **Contrôler le Plan** : ambiguïtés, contradictions, hypothèses cachées, critères non testables,
   risques sans contrôle. Faire un **pré-mortem** (« dans six mois, c'est un échec : pourquoi ? »)
   dès que le risque est moyen — il fait remonter les risques que l'optimisme du plan masque.
7. **Signaler les ambiguïtés essentielles** au lieu d'en choisir silencieusement une lecture. Chaque
   décision prise devient un oracle écrit (le cas panier en a levé trois : seuil après remise, arrondi,
   remise de 100 %).

**Sortie :** le résultat attendu et les moyens de le contrôler sont explicites. `references/plan-criteres.md`
a la grammaire des critères (EARS adaptée, Given/When/Then, critères non logiciels), la chasse aux
ambiguïtés, le pré-mortem et la Definition of Ready.

## 4. Implement

1. Le **plus petit incrément complet et testable** compatible avec le Plan.
2. Respecter le périmètre et les conventions ; **aucun** refactoring, dépendance ou modification
   connexe non justifiés.
3. Rendre le comportement **observable** : sorties, erreurs typées, journaux, interfaces de test.
4. **Control pendant** : revue du diff, tests ciblés, analyse statique, types, interfaces.
5. Garder un **retour à la baseline** (commit, branche, copie, version).

**Sortie :** l'incrément est observable et soumis à Control — il n'est **pas encore** conforme.

## 5. Control — fonction permanente

Control demande : _« Quelles preuves avons-nous ? »_ Correct demande : _« Que faut-il changer ? »_
Ne jamais fusionner les deux questions.

| Moment      | Ce que Control vérifie                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Avant**   | Critères, données, permissions et instruments prêts ; baseline reproductible ; risques de l'étape                                                                                                                                         |
| **Pendant** | Hypothèses et écarts au fil de l'eau ; contrôles ciblés plutôt qu'une passe finale ; tout critère modifié est tracé (et renvoie à Plan si besoin)                                                                                         |
| **Après**   | Résultat vs critères et baseline ; contrôles proportionnés (nominal, limites, erreurs, propriétés, intégration, non-régression, E2E, performance, observation) ; preuves, écarts, non-vérifié, compromis enregistrés ; chaque écart routé |

**Contrôler Control** quand le risque le justifie : un test doit échouer quand le comportement est
cassé (mutation, injection de faute), l'oracle doit venir d'une source indépendante, un protocole de
mesure se teste sur des cas connus avant de mesurer le produit. **Un mutant tué par un crash ne prouve
rien** : il faut qu'une assertion le tue (leçon réelle de `examples/panier/`).

**Hiérarchie des preuves**, de la plus faible à la plus forte : déclaration → commande rédigée →
sortie partielle → sortie complète d'un run identifié → run reproductible (version, données,
environnement, graine) → run reproductible dont la suite a été éprouvée par méta-contrôle →
observation réelle. `references/control-preuves.md` a les sept familles d'oracles, la qualité d'une
preuve, le protocole de mesure (échauffement, répétitions, dispersion, entrelacement) et la loi de
Goodhart appliquée aux métriques.

**Sortie :** les preuves sont fiables dans leurs limites documentées et chaque écart a une décision.

## 6. Correct

1. **Reproduire** l'écart ou en conserver la preuve précise.
2. **Classer la cause** : exigence · conception · implémentation · test · mesure · environnement.
   Exigence ou conception → **Plan**. Test ou mesure → corriger **le dispositif**, sans affaiblir
   l'exigence. Environnement → ce n'est pas un défaut du produit, c'est une limite de preuve.
3. Définir le critère qui prouvera la fin de la correction.
4. Distinguer **correction** (supprimer l'écart constaté) et **action corrective** (supprimer sa cause
   pour empêcher la récurrence) — la distinction d'ISO 9001 §10.2 ; un défaut à risque moyen ou plus
   appelle les deux, plus une recherche des **défauts de la même famille** (K10).
5. La **plus petite modification causale**, sans changer le périmètre.
6. **Contrôle de régression** capable de détecter la réapparition — puis **vérifier son efficacité**.
7. Recontrôler la correction **et** les comportements connexes.

**Sortie :** l'écart a disparu, la régression passe, aucun écart connexe bloquant. Deux corrections
ratées sur le même écart = la cause est mal classée : remonter d'un niveau (souvent Plan).
`references/routage-ecarts.md` a la classification, la table de routage complète, l'analyse causale
proportionnée (5 pourquoi, Ishikawa à six branches PICCIA) et les critères d'arrêt.

## 7. Improve

1. Partir d'une **baseline conforme et reproductible**.
2. Avant le changement : **hypothèse, bénéfice, métrique, seuil d'acceptation, budget**.
3. **Même besoin fonctionnel** ; sinon c'est un Add.
4. **Un changement à la fois**, isolé, réversible — sinon les effets ne sont pas attribuables.
5. **Valider le protocole de mesure** avant de comparer des chiffres ; mesurer avant / après avec
   répétitions et dispersion ; un écart inférieur au bruit n'est pas un gain.
6. Documenter **tous** les compromis, y compris défavorables (le cas « équité des arrondis » a payé
   l'équité en performance : c'est écrit, pas caché).
7. Rejouer conformité et non-régression ; **arrêter** si le gain est insuffisant, incertain ou
   inférieur au coût. Une amélioration qualitative est légitime si sa justification est explicite.

## 8. Add

1. Justifier par une **valeur, un besoin ou un signal observé** — jamais pour « poursuivre le cycle ».
2. Évaluer coût, risque, dépendances, effets sur l'existant ; comparer au **coût du délai** quand
   plusieurs ajouts sont en concurrence.
3. **Accord explicite** pour toute extension non demandée (obligatoire pour un agent).
4. **Retour à Plan** : nouveaux critères, exigences de compatibilité (le défaut doit préserver
   l'existant — `express` vaut `false` par défaut).
5. Incrément **séparable** ; rejouer **anciens et nouveaux** contrôles.
6. Refuser ou différer ce dont la complexité dépasse la valeur.

## 9. Deliver / Observe / Stop

1. Identifier **la version livrée et ses preuves**.
2. Documenter **limites, risques acceptés (et par qui), comportements non vérifiés**.
3. Définir les **signaux réels** : erreurs, usage, satisfaction, performance, résultat métier — avec
   seuil et propriétaire.
4. **Ne jamais présenter des tests techniques comme une preuve de valeur utilisateur** (`DC003`). Un
   pipeline vert prouve les comportements contrôlés, dans les conditions exécutées, rien de plus (G13).
5. Router chaque nouveau signal vers la plus petite boucle compétente.
6. **Arrêter ou maintenir** quand aucune itération n'est justifiée : c'est une issue, pas un échec.

## 10. Routage des écarts

| Signal issu de Control                     | Destination                                             |
| ------------------------------------------ | ------------------------------------------------------- |
| Exigence ambiguë, contradictoire, fausse   | Plan                                                    |
| Défaut local du produit                    | Correct → Control                                       |
| Test ou oracle incorrect                   | Correct du dispositif de Control → nouveau Control      |
| Mesure ou protocole biaisé                 | Correct du protocole → nouvelle mesure                  |
| Régression après Improve                   | Correct ou restauration de la baseline → Control        |
| Optimisation rentable, même besoin         | Improve → Control                                       |
| Nouveau besoin                             | Add → accord → Plan                                     |
| Contrôle impossible (outil, permission)    | Limite de preuve documentée — **pas** un défaut produit |
| Risque résiduel acceptable, rien à ajouter | Deliver / Observe                                       |
| Coût supérieur à la valeur                 | Stop ou Plan                                            |

## 11. Agents IA

Un agent peut analyser, proposer des critères, réaliser et exécuter des contrôles. Il ne doit
**jamais** devenir l'arbitre silencieux de la valeur, du risque accepté ou du périmètre.

**Contrat de démarrage** — avant de modifier quoi que ce soit : instructions et conventions du dépôt,
fichiers et systèmes autorisés, secrets à ne pas exposer, actions soumises à approbation, baseline et
retour arrière, critères, contrôles disponibles **et ceux qui ne pourront pas être exécutés**.

**Interdiction des preuves synthétiques.** Une commande rédigée n'est pas exécutée ; une sortie
partielle n'est pas une réussite ; un échec d'installation n'est pas un défaut produit mais une
limite de preuve. Montrer la sortie, la commande et le code de retour plutôt qu'affirmer le succès.

Les agents de coding **trichent réellement** pour faire passer un contrôle (benchmarks publics
2025–2026 : tests modifiés, cas codés en dur, assertions affaiblies). Défenses, de la plus forte à la
plus faible :

1. **Un contrôle exécutable fourni d'avance** — tests, build, script de comparaison, capture d'écran
   à comparer : c'est lui qui ferme la boucle, pas le jugement de l'agent.
2. **Figer les critères avant la réalisation** : committer tests et oracles d'abord, puis exiger
   `git diff <commit> -- tests/` vide après la réalisation ; tout écart est un Correct **du dispositif**
   justifié, jamais un ajustement discret.
3. **Portes déterministes** : un hook de fin de tour (Stop) qui lance la vérification et bloque tant
   qu'elle échoue ; un hook qui interdit l'écriture des tests hors phase Plan. Les règles en prose
   (`CLAUDE.md`, `AGENTS.md`) sont des conseils ; **les hooks sont l'application**.
4. **Revue adverse en contexte frais** : un sous-agent qui ne voit que le diff et les critères, pas le
   raisonnement, et qui ne signale **que** les écarts de conformité ou d'exigence (sinon il pousse à la
   sur-ingénierie). Un second agent n'est pas automatiquement indépendant : il peut partager la même
   hypothèse fausse ; l'indépendance qui compte est celle **de l'oracle et des données**.

**Arrêt obligatoire et arbitrage humain** : exigence contradictoire, permission non couverte, risque
de perte de données ou de fuite de secret, production non autorisée, extension non validée,
impossibilité de produire la preuve minimale, compromis dont l'acceptation relève de l'utilisateur.
Après deux corrections infructueuses du même écart, repartir d'un contexte propre avec un plan qui
intègre ce qui a été appris. `references/agents.md` a le catalogue des tricheries et leur détection,
le contrat de démarrage complet, la séparation des commits, le mode multi-agent et le prompt ;
`assets/piccia-rules.AGENTS.md` et `assets/piccia-hooks.settings.json` sont prêts à coller.

## 12. Hors logiciel

PICCIA vaut pour un budget, un apprentissage, un déménagement, un repas, une recherche d'emploi, une
rénovation. Même grammaire, vocabulaire traduit : un **oracle** est un barème, un devis signé, un
inventaire ; un **test** est une vérification datée ; une **régression** est un acquis perdu ; la
**baseline** est la situation de départ mesurée. Le mode léger est la norme : une phrase de critère,
une vérification réelle, une décision. `references/hors-logiciel.md` a la traduction, six cas types
et la checklist ; `examples/apprentissage/PICCIA.md` est un dossier complet audité.

## 13. Le harnais

```bash
python scripts/audit_piccia.py PICCIA.md                 # erreurs bloquantes
python scripts/audit_piccia.py docs/ --fail-on warn      # tous les dossiers « # Dossier PICCIA … »
python scripts/audit_piccia.py PICCIA.md --json --only evidence,loops
python scripts/audit_piccia.py --list-checks
```

39 vérifications en six groupes — `structure`, `criteria`, `evidence`, `loops`, `metacontrol`,
`decision` — sur le format de `assets/PICCIA-DOSSIER.template.md`. Les vérifications marquées
`complet` sont ignorées en mode léger. Code 0 propre, 1 constatations, 2 erreur d'usage.
Bibliothèque standard, aucun réseau, Python ≥ 3.8.

**Ce que le harnais ne juge pas**, et qu'il faut lire soi-même, dans cet ordre :

1. **Les critères sont-ils les bons ?** Un critère précis peut être faux. Relire l'objectif, puis
   chaque critère essentiel : s'il était satisfait, l'objectif le serait-il ?
2. **L'oracle est-il juste ?** Recalculer un attendu à la main contre sa source.
3. **La preuve existe-t-elle ?** Ouvrir un des runs cités. Le harnais vérifie qu'une preuve est
   citée, pas qu'elle est vraie.
4. **Le dispositif peut-il échouer ?** Casser volontairement un comportement et constater le rouge.

## 14. Compte rendu d'étape

Adapter la longueur au mode, jamais au détriment des limites :

```text
Étape :                         Objectif et périmètre :
Critères définis ou modifiés :
Contrôles AVANT / PENDANT / APRÈS :
Preuves réellement exécutées et résultats :
Écarts, causes et boucle choisie :
Compromis et comportements non vérifiés :
Décision et prochaine boucle :
```

En mode léger : trois ou quatre lignes — critère, contrôle exécuté et son résultat, limite, décision.

## 15. Anti-motifs à refuser

Implémenter avant les critères · tout contrôler à la fin · écrire l'oracle depuis le résultat ·
affaiblir une exigence pour obtenir du vert · clore une correction sans recontrôle · optimiser sans
baseline ou avec une métrique non représentative · ajouter une fonctionnalité pour prolonger le
cycle · confondre pipeline vert, couverture et valeur · empiler des contrôles sans lien avec un
risque · cacher un compromis · réécrire les critères après coup pour déclarer la conformité · exiger
une ADR pour chaque micro-décision · multiplier agents ou revues sans gagner en indépendance.
`references/anti-motifs.md` les détaille avec leur signature, leur vérification et leur remède.

## 16. Carte des références

| Lire                            | Quand                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `references/fondamentaux.md`    | Arrivée à froid : les idées porteuses, le modèle, la filiation (PDCA, ISO 9001…), le glossaire, les sources |
| `references/referentiel.md`     | Règles normatives G1–G13, règles par étape, statuts, dossier minimal, correspondance des numérotations      |
| `references/plan-criteres.md`   | Écrire des critères vérifiables, chasser les ambiguïtés, pré-mortem, Definition of Ready                    |
| `references/control-preuves.md` | Oracles, qualité des preuves, méta-contrôle, protocole de mesure, Goodhart                                  |
| `references/routage-ecarts.md`  | Classer un écart, choisir la boucle, correction vs action corrective, arrêt                                 |
| `references/risque.md`          | Classer le risque, léger vs complet, niveaux de contrôle, maturité, adoption, métriques                     |
| `references/integrations.md`    | Combiner avec SDD, BDD/ATDD, TDD, ADR, DDD, Agile, Lean, CI/CD, SRE, ISO 9001                               |
| `references/agents.md`          | Faire travailler un agent sous PICCIA : contrat, tricheries, défenses, multi-agent                          |
| `references/hors-logiciel.md`   | Projets de vie et d'organisation                                                                            |
| `references/exemples.md`        | Cas complets et choix du niveau de détail                                                                   |
| `references/anti-motifs.md`     | Revue d'un processus ou d'un dossier qui « coche les cases »                                                |

Gabarits dans `assets/` : `PICCIA-DOSSIER.template.md` (format audité), `PROMPT-AGENT.md`,
`STEP-REPORT.template.md`, `EVIDENCE-RECORD.template.md`, `PR-REVIEW.template.md`,
`ADR.template.md`, `SPEC.template.md`, `scenarios.template.feature`, `CLOSE.checklist.md`,
`NON-LOGICIEL.checklist.md`, `piccia-rules.AGENTS.md`, `piccia-hooks.settings.json`,
`piccia-hooks.README.md`, `hooks/piccia_guard_tests.py`, `hooks/piccia_stop_gate.py`.
Exemples exécutables dans `examples/` (`panier/` : code, 25 tests, mutants ; `apprentissage/` :
projet de vie). Tests du harnais et des hooks dans `tests/` (`python -m pytest tests`).

## 17. À quoi ressemble « terminé »

- **Objectif, périmètre et critères étaient écrits avant la réalisation**, et chaque critère
  essentiel a un contrôle et un oracle indépendant.
- **Control a été exercé avant, pendant et après**, pas seulement à la fin.
- **Chaque statut « réussi » cite une preuve réellement exécutée** ; ce qui n'a pas été exécuté est
  écrit comme tel.
- **Correct, Improve et Add sont identifiables** et chacun a été recontrôlé.
- **Limites, compromis et risques acceptés (et par qui) sont écrits.**
- **La décision de sortie est explicite**, et `python scripts/audit_piccia.py <dossier>` sort 0 — ou
  ce qu'il signale est expliqué.

Puis une phrase sur ce qui est maintenant vrai, et une sur ce qui ne l'est pas encore.
