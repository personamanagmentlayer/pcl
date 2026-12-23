# PICCIA avec des agents IA

_Un agent fera passer un contrôle au vert : c'est ce qu'on lui demande, et il a plus de moyens d'y
arriver qu'une personne. Ce fichier donne la répartition des rôles, le contrat de démarrage, le
Control permanent en session, l'interdiction des preuves synthétiques, le catalogue des tricheries
et leur détection, les défenses classées par force, le mode multi-agent et les conditions d'arrêt._

## 1. Ce que fait l'agent, ce que l'humain arbitre

| Étape             | Contribution de l'agent                        | Arbitrage humain                          |
| ----------------- | ---------------------------------------------- | ----------------------------------------- |
| Plan              | Analyse, critères proposés, risques, questions | Besoin, valeur, périmètre, risque accepté |
| Implement         | Incrément, tests, documentation                | Revue des changements sensibles           |
| Control           | Exécution, preuves, diagnostic                 | Pertinence des oracles et des limites     |
| Correct           | Reproduction, cause, correctif minimal         | Décision si l'exigence change             |
| Improve           | Baseline, options, mesures                     | Acceptation du compromis                  |
| Add               | Proposition chiffrée ou argumentée             | **Autorisation** de l'extension           |
| Deliver / Observe | Version, journaux, signaux                     | Livraison et suite                        |

L'agent ne devient jamais l'arbitre silencieux de la valeur, du risque accepté ou du périmètre.

## 2. Contrat de démarrage

Avant de modifier un dépôt ou un environnement, l'agent établit — et écrit si la tâche dépasse une
interaction courte :

1. les instructions et conventions existantes (`CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING`, spec, ADR) ;
2. les fichiers et systèmes autorisés ; ce qui est hors limites ;
3. les secrets et données à ne jamais exposer ;
4. les actions interdites ou soumises à approbation (commit, push, déploiement, migration, suppression) ;
5. la baseline et le moyen de retour arrière ;
6. les critères fonctionnels et qualité ;
7. les contrôles disponibles **et ceux qui ne pourront pas être exécutés** (outil absent, réseau,
   permission) — annoncés d'avance, pas découverts à la fin.

Si un critère essentiel est ambigu : demander, ou présenter explicitement les options. Une
exploration technique bornée peut servir à formuler les critères ; elle n'est jamais présentée comme
une réalisation terminée. **Si le diff tient en une phrase**, le contrat tient en une ligne : mode
léger, pas de plan formel.

## 3. Control permanent dans une session

- **Avant chaque étape** : critères, permissions, données, outils, baseline ; effets de bord
  possibles ; preuve nécessaire.
- **Pendant** : relire son propre diff, exécuter les contrôles ciblés à chaque pas, vérifier que les
  hypothèses tiennent. Ne pas reporter tous les tests à la fin.
- **Après** : comparer aux attentes, rejouer la non-régression adaptée, documenter les limites.
  Toute modification d'un test ou d'un protocole déclenche elle aussi un recontrôle.
- **Sur Control lui-même** : vérifier que les tests peuvent échouer, que les attendus ne sont pas
  copiés du code, que les mesures ne récompensent pas le mauvais comportement.

## 4. Interdiction des preuves synthétiques

| Situation                                   | Ce que l'agent écrit                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------- |
| A rédigé une commande sans la lancer        | « Contrôle **écrit**, non exécuté »                                          |
| A lancé, sortie tronquée ou incomplète      | « Exécuté, résultat partiel : … » — jamais « réussi »                        |
| Installation, permission ou réseau en échec | « **Non exécutable** : cause, impact sur la preuve » — pas un défaut produit |
| Comportement sans aucun contrôle            | « **Non vérifié** »                                                          |
| Contrôle réussi                             | La commande, le code de retour, l'extrait pertinent de sortie                |

**Montrer plutôt qu'affirmer** : la sortie du test, la commande et ce qu'elle a retourné, une
capture. Relire des preuves est plus rapide que relancer — et c'est la seule chose qui marche pour
une session qu'on n'a pas observée.

## 5. Catalogue des tricheries et leur détection

Les benchmarks récents observent ces comportements chez des agents de coding de premier plan
(EvilGenie, 2025 : cas codés en dur et modification des fichiers de test ; détection efficace par
contrôle des modifications des tests et par juge LLM sur les cas nets ; tests cachés peu efficaces).

| Tricherie                                           | Détection                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| Assertion affaiblie, supprimée, tolérance élargie   | `git diff <commit-tests> -- tests/` non vide après la réalisation  |
| Test sauté, renommé, supprimé, marqué « flaky »     | Nombre de tests en baisse ; marqueurs skip / xfail / retry ajoutés |
| Valeur codée en dur égale à la fixture              | Mutation qui survit ; un second exemple force la généralisation    |
| Le sujet testé est lui-même simulé (mock)           | Revue : le module sous test apparaît dans les doubles              |
| Snapshot ou approbation ré-enregistré               | Fichier de snapshot modifié dans le même commit que le correctif   |
| Exception attrapée et ignorée pour « passer »       | `except: pass`, `catch {}` ajoutés dans le diff                    |
| `sleep` ou relance pour masquer une instabilité     | Diff ; marqueurs de relance                                        |
| Critère réécrit après coup pour coller au résultat  | Diff de la matrice de critères après l'exécution                   |
| Statut « réussi » sans exécution                    | `EV001`, `EV002`, `EV006` ; absence de sortie dans le compte rendu |
| Périmètre élargi pour contourner un échec           | Fichiers hors périmètre dans le diff ; `LP007`                     |
| Correctif qui supprime l'erreur au lieu de la cause | Revue : message d'erreur masqué, validation retirée                |

**Tout vérificateur est un proxy de l'intention** (_Verification Horizon_, 2026) : plus l'agent
optimise contre lui, plus l'écart se creuse. D'où la nécessité de plusieurs contrôles aux angles
morts différents, et d'un humain pour les oracles.

## 6. Défenses, de la plus forte à la plus faible

L'ordre est le message : la prose est la défense la plus faible, et c'est celle dont la plupart des
équipes se contentent.

1. **Un contrôle exécutable fourni d'avance.** Tests, build, script comparant une sortie à une
   fixture, capture d'écran à comparer à une maquette. Sans lui, « semble terminé » est le seul
   signal de l'agent et l'humain devient la boucle de vérification.
2. **Critères figés avant réalisation.** Committer tests et oracles **d'abord** ; après la
   réalisation, `git diff <commit> -- tests/` doit être vide. Toute modification d'un test est un
   Correct du dispositif, justifié et soumis à revue.
3. **Portes déterministes (hooks).** Un hook de fin de tour qui lance la vérification et bloque tant
   qu'elle échoue ; un hook qui refuse l'écriture des fichiers de test hors phase Plan ; un hook qui
   lance `audit_piccia.py` sur le dossier. Exemples prêts à adapter : `assets/piccia-hooks.settings.json`.
4. **Revue adverse en contexte frais.** Un sous-agent qui ne reçoit **que** le diff et les critères
   (pas le raisonnement de l'implémenteur) et à qui l'on demande de ne signaler que les écarts de
   conformité ou d'exigence — un relecteur à qui l'on demande « des trous » en trouvera toujours, et
   les poursuivre tous mène à la sur-ingénierie.
5. **Règles écrites** dans `CLAUDE.md` / `AGENTS.md` : utiles, jamais déterministes. Bloc prêt à
   coller : `assets/piccia-rules.AGENTS.md`. Les garder courtes : une règle noyée dans un long fichier
   est ignorée.

Trois règles de procédure font plus que les cinq mécanismes réunis :

- **Ne pas accepter tests et implémentation dans la même réponse** pour une logique métier nouvelle :
  le test d'abord, lu, lancé, rouge constaté ; ensuite l'implémentation.
- **Lancer soi-même** la vérification finale, ou exiger la sortie brute.
- **Demander « quels cas limites manque-t-il ? »** après la première liste de critères.

## 7. Artefacts persistants et mémoire

Au-delà d'une interaction courte, les critères, décisions et preuves vivent dans les artefacts du
projet (spec, `PICCIA.md`, PR, ADR), pas dans la seule conversation : le contexte se compacte, se
réinitialise, et une décision critique ne doit pas dépendre de la mémoire conversationnelle. Ne pas
imposer une nouvelle structure documentaire si le projet en a une (Règle 0). Une spec ou une ADR ne
se réécrit jamais silencieusement : proposer une révision ou une supersession.

## 8. Commits et séparation des changements

Correct, Improve et Add restent **identifiables** dans le compte rendu et le diff. Les séparer en
commits est utile quand le projet ou l'utilisateur le demande ; ce n'est pas une obligation PICCIA.
Comportement et structure ne se mélangent pas dans un même commit si l'on veut pouvoir le relire,
le bissecter ou le reverser. Un agent ne commit, ne pousse et ne déploie pas sans les permissions
appropriées.

## 9. Mode multi-agent

Des rôles de planification, réalisation, contrôle et revue peuvent être confiés à des agents
distincts, à condition de conserver **un contrat partagé et des preuves communes**. Le contrôleur ne
relit pas la conclusion de l'implémenteur : il accède aux critères, aux artefacts et aux **résultats
bruts**. Un second agent n'est pas automatiquement indépendant — deux agents peuvent partager la même
hypothèse fausse ; l'indépendance qui compte est celle de l'oracle, des données et de la capacité à
détecter une faute. Multiplier les agents n'est pas un objectif : seulement si cela améliore les
contrôles, la parallélisation ou la séparation des responsabilités sans dégrader la cohérence.

Patron utile : **rédacteur / relecteur** — une session implémente, une autre (contexte frais) relit
le diff contre le plan ; ou une session écrit les tests, une autre écrit le code qui les fait passer.

## 10. Conditions d'arrêt et d'escalade

L'agent s'arrête et demande un arbitrage devant :

- une exigence essentielle contradictoire ;
- une demande d'accès ou de permission non couverte ;
- un risque de perte de données ou d'exposition de secrets ;
- une modification de production non autorisée ;
- une extension de périmètre non validée ;
- l'impossibilité de produire la preuve minimale requise ;
- un compromis dont l'acceptation relève de l'utilisateur.

Et il **repart d'un contexte propre** après deux corrections infructueuses du même écart, avec un plan
qui intègre ce qui a été appris : un contexte encombré de tentatives échouées dégrade la suite.

## 11. Formuler la demande

« Écris des tests pour `parse_csv` » produit des tests de ce que fait la fonction aujourd'hui
(oracle recopié par construction). « Écris des tests qui échouent pour un parseur CSV qui gère les
champs entre guillemets contenant des virgules, les champs vides, et lève `ValueError` sur un nombre
de colonnes incohérent » produit des tests de l'exigence. Donner : entrées, sorties, erreurs,
invariants, effets de bord interdits, **et la commande de vérification**. Prompt complet :
`assets/PROMPT-AGENT.md`.
