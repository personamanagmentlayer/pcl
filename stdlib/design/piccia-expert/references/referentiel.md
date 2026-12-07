# Référentiel normatif

_Les règles de conformité PICCIA, consolidées à partir des deux documents fondateurs. DOIT /
DEVRAIT / PEUT au sens de `fondamentaux.md` §6. Chaque règle mécaniquement décidable cite la
vérification de `scripts/audit_piccia.py` qui la porte ; les autres relèvent de la revue._

## 0. Numérotation retenue

Les deux documents fondateurs numérotent différemment les règles générales. Ce skill adopte celle du
**Référentiel consolidé (G1–G13)**, plus récente et plus complète, et porte « critères préalables »
comme invariant `INV1`. Correspondance :

| Document initiatique v1.0        | Ce skill          |
| -------------------------------- | ----------------- |
| G1 Valeur                        | G1                |
| G2 Critères préalables           | INV1 (+ P3, P9)   |
| G3 Périmètre explicite           | G2                |
| G4 Proportionnalité              | G3                |
| G5 Plus petite boucle compétente | G4                |
| G6 Control permanent             | G5                |
| G7 Preuve avant statut           | G6                |
| G8 Reproductibilité              | G8 (traçabilité)  |
| G9 Oracle explicite              | G9                |
| G10 Recontrôle                   | G7                |
| G11 Réversibilité                | G10               |
| G12 Sortie et arrêt              | G11 + G12         |
| —                                | G13 (tests verts) |

Citer « G7 » sans préciser la source est donc ambigu dans une équipe qui lit les deux documents :
citer le skill, ou l'intitulé.

## 1. Règles générales

| Règle   | Énoncé                                                                                                                                                                                                                 | Contrôle                           |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **G1**  | **Finalité.** Toute itération DOIT poursuivre un résultat utile et identifiable. L'activité, la couverture ou le nombre d'artefacts NE sont PAS une preuve de valeur.                                                  | `ST001`, revue                     |
| **G2**  | **Périmètre explicite.** Périmètre et non-périmètre DOIVENT être distingués. Correct et Improve NE DOIVENT PAS introduire de fonctionnalité.                                                                           | `ST002`, `ST003`                   |
| **G3**  | **Proportionnalité.** La profondeur des contrôles et la richesse des artefacts DOIVENT suivre impact, probabilité, détectabilité, réversibilité et incertitude.                                                        | `ST007`, `MC001`, `MC002`          |
| **G4**  | **Plus petite boucle compétente.** Tout écart DOIT être traité dans la boucle la plus locale capable de résoudre sa cause.                                                                                             | `LP002`, revue                     |
| **G5**  | **Control continu.** Control DOIT pouvoir intervenir avant, pendant et après chaque étape ; les validations finales ne remplacent pas les contrôles continus.                                                          | `LP011`, `ST008`                   |
| **G6**  | **Preuve avant statut.** Aucun résultat NE DOIT être déclaré contrôlé, corrigé, amélioré ou livrable sans preuve adaptée.                                                                                              | `EV001`, `EV006`, `EV007`          |
| **G7**  | **Recontrôle.** Toute modification du produit, du plan, des tests ou du dispositif de mesure DOIT être suivie d'un contrôle proportionné.                                                                              | `LP009`                            |
| **G8**  | **Traçabilité et reproductibilité.** Une exigence DOIT pouvoir être reliée à ses critères, contrôles, résultats et décisions ; les preuves importantes DOIVENT préciser version, données, environnement et conditions. | `CR005`, `CR007`, `EV004`, `LP012` |
| **G9**  | **Oracle explicite.** Un contrôle DOIT définir comment distinguer un résultat correct d'un incorrect, à partir des exigences ou d'une source de vérité, pas du résultat observé.                                       | `CR002`, `EV003`                   |
| **G10** | **Réversibilité.** Une baseline correcte DEVRAIT être conservée ou restaurable pour tout changement risqué.                                                                                                            | `LP005`, revue                     |
| **G11** | **Add facultatif.** Aucune itération N'EST obligée d'ajouter ; livrer, observer, maintenir ou arrêter sont légitimes.                                                                                                  | `LP007`, `LP008`                   |
| **G12** | **Critères d'arrêt.** Correct et Improve DOIVENT avoir des conditions de sortie (budget, seuil de risque, gain marginal).                                                                                              | `ST006`, revue                     |
| **G13** | **Pas d'inférence absolue depuis des tests verts.** Des tests réussis prouvent seulement les comportements contrôlés, dans les conditions exécutées.                                                                   | `ST005`, `DC003`                   |

## 2. Règles par étape

### Plan

- **P1** DOIT définir objectif, bénéficiaires et résultat observable.
- **P2** DOIT définir périmètre, non-périmètre, contraintes, dépendances et permissions.
- **P3** DOIT définir des critères d'acceptation mesurables ou vérifiables (`CR003`, `CR004`).
- **P4** DEVRAIT identifier les attributs de qualité pertinents (taxonomie §4).
- **P5** DEVRAIT définir invariants, cas limites et conditions d'erreur importants.
- **P6** DOIT définir données de référence et baseline quand une comparaison viendra.
- **P7** DOIT définir critères d'arrêt et niveau de contrôle proportionné au risque.
- **P8** DOIT contrôler le plan : ambiguïtés, contradictions, hypothèses cachées, critères non
  testables, risques sans contrôle.
- **P9** Le plan est prêt quand le résultat attendu **et** les moyens de le contrôler sont explicites.

### Implement

- **I1** DOIT produire le plus petit incrément complet et testable compatible avec le plan.
- **I2** DOIT respecter le périmètre ; toute extension passe par Add puis Plan.
- **I3** DOIT rendre le comportement observable (sorties, erreurs, journaux, interfaces de test).
- **I4** DEVRAIT exercer les contrôles continus appropriés pendant la réalisation.
- **I5** DEVRAIT séparer hypothèses, données et décisions de calcul.
- **I6** L'implémentation N'EST PAS réputée conforme avant le contrôle prévu.

### Control

- **K1** DOIT construire le dispositif à partir des exigences et des risques, pas des seuls chemins
  du code.
- **K2** DOIT choisir des contrôles adaptés — nominaux, limites, erreurs, propriétés,
  non-régression, intégration, bout en bout, performance, observation — de préférence de familles
  dont les angles morts diffèrent.
- **K3** DOIT définir les résultats attendus avant d'enregistrer les résultats obtenus.
- **K4** DOIT rendre les contrôles reproductibles : version, données, dépendances, environnement,
  graine aléatoire.
- **K5** DOIT rechercher les défauts des instruments : tests incomplets, oracles faux, données
  biaisées, protocoles incorrects.
- **K6** DEVRAIT contrôler le contrôle quand le risque le justifie (mutation, injection de faute,
  contre-exemple, revue indépendante) ; DOIT le faire en risque élevé (`MC001`).
- **K7** DOIT comparer aux critères et documenter les écarts, y compris les compromis défavorables.
- **K8** DOIT diagnostiquer la classe de l'écart : exigence, conception, implémentation, test,
  mesure, environnement (`LP001`).
- **K9** DOIT router l'écart vers la plus petite boucle compétente.
- **K10** Après une correction, DEVRAIT rechercher les défauts de la même famille et les
  régressions connexes.
- **K11** Un contrôle PEUT être informel et continu, mais les portes critiques DOIVENT produire une
  preuve explicite.
- **K12** Si le test ou la métrique est invalide, DOIT corriger d'abord le dispositif avant de
  conclure sur le produit.

### Correct

- **C1** DOIT reproduire l'écart ou documenter précisément sa preuve avant modification (`LP003`).
- **C2** DOIT identifier la cause racine dans la mesure proportionnée au risque (`LP001`).
- **C3** DOIT choisir la plus petite modification capable de rétablir la conformité.
- **C4** NE DOIT PAS changer le périmètre fonctionnel sous couvert de correction.
- **C5** DEVRAIT ajouter ou renforcer un contrôle capable de détecter la réapparition (`LP004`).
- **C6** Si l'exigence ou la conception est fausse, DOIT revenir à Plan (`LP002`).
- **C7** Si le test est faux, DOIT corriger le test sans affaiblir l'exigence.
- **C8** DOIT soumettre la correction à Control ; une correction non contrôlée reste ouverte (`LP009`).
- **C9** Clore uniquement quand l'écart a disparu et que les contrôles connexes sont acceptables.
- **C10** (apport ISO 9001 §10.2) Pour un écart à risque moyen ou plus, DEVRAIT distinguer la
  correction (l'écart) de l'action corrective (la cause) et vérifier l'efficacité de la seconde.

### Improve

- **M1** DOIT partir d'une baseline conforme et reproductible (`LP005`).
- **M2** DOIT formuler hypothèse et mesure de bénéfice avant le changement (`LP006`).
- **M3** NE DOIT PAS modifier le besoin fonctionnel ; sinon Add.
- **M4** DEVRAIT limiter les changements simultanés pour attribuer les effets et revenir en arrière.
- **M5** DOIT valider le protocole avant de comparer les chiffres.
- **M6** DOIT mesurer avant / après et documenter les compromis, y compris défavorables.
- **M7** DOIT rejouer conformité et non-régression.
- **M8** DEVRAIT arrêter quand le bénéfice est insuffisant, incertain ou inférieur au coût.
- **M9** Une amélioration non mesurée PEUT être retenue pour une raison qualitative explicite.

### Add

- **A1** DOIT être justifié par une hypothèse de valeur, un besoin ou un signal observable.
- **A2** DOIT évaluer coût, risque, dépendances et effets sur l'existant.
- **A3** DOIT être traité comme un changement de périmètre et revenir à Plan (`LP008`).
- **A4** DOIT définir de nouveaux critères et les exigences de compatibilité.
- **A5** DEVRAIT produire un incrément séparable.
- **A6** DOIT rejouer les contrôles existants et les nouveaux.
- **A7** DEVRAIT être refusé ou différé quand sa valeur ne compense pas sa complexité.
- **A8** Pour un agent, tout ajout non demandé DOIT recevoir un accord explicite (`LP007`).

### Deliver / Observe / Stop

- **D1** DOIT livrer une version identifiée dont les contrôles requis sont connus (`DC001`).
- **D2** DOIT documenter limites restantes et risques acceptés — et qui les accepte.
- **D3** DEVRAIT observer les effets réels par des signaux adaptés (`DC002`).
- **D4** NE DOIT PAS présenter des tests techniques comme une preuve de valeur utilisateur (`DC003`).
- **D5** DOIT router tout nouveau signal vers la plus petite boucle compétente.
- **D6** DEVRAIT arrêter ou maintenir quand aucune itération n'est justifiée.

## 3. Statuts — hiérarchie et transitions

| Statut             | Signification                                           | Exige                                     |
| ------------------ | ------------------------------------------------------- | ----------------------------------------- |
| **prévu**          | Contrôle décidé, pas nécessairement écrit               | Un contrôle et un oracle nommés           |
| **écrit**          | Artefact créé (test, protocole, checklist), non exécuté | Son emplacement                           |
| **exécuté**        | Lancé dans un environnement identifié                   | Une trace d'exécution                     |
| **réussi**         | Résultat conforme à l'oracle                            | La sortie ou la référence du run          |
| **échoué**         | Écart observé                                           | La sortie et une décision de routage      |
| **non exécutable** | Bloqué par outil, permission ou environnement           | Cause **et** impact sur la preuve         |
| **non vérifié**    | Aucun contrôle ne couvre le comportement                | Une ligne dans « Limites et non-vérifié » |

Transitions licites : prévu → écrit → exécuté → réussi | échoué ; prévu → non exécutable ;
échoué → (Correct) → exécuté. **Interdites** : prévu → réussi (saut d'exécution), échoué → réussi
sans nouvelle exécution, réussi conservé après modification de l'objet contrôlé sans recontrôle.

## 4. Taxonomie des critères

| Catégorie (préfixe)     | Question                                                |
| ----------------------- | ------------------------------------------------------- |
| Fonctionnel (F)         | Le comportement attendu est-il produit ?                |
| Interface (I)           | Le contrat d'entrée / sortie est-il respecté ?          |
| Données (D)             | Invariants et migrations sont-ils sûrs ?                |
| Compatibilité (C)       | Les usages existants sont-ils préservés ?               |
| Sécurité (S)            | Permissions, secrets, abus sont-ils contrôlés ?         |
| Fiabilité (Y)           | Erreurs, reprises, dégradations sont-elles maîtrisées ? |
| Performance (P)         | La cible est-elle tenue sur une charge définie ?        |
| Équité (Q)              | Une règle produit-elle un biais systématique ?          |
| Utilisabilité (U)       | L'utilisateur accomplit-il le parcours ?                |
| Maintenabilité (M)      | Le changement reste-t-il compréhensible et réversible ? |
| Observabilité (O)       | Effets et erreurs sont-ils visibles ?                   |
| Limite (L) / Erreur (E) | Frontières et entrées invalides                         |
| Régression (R)          | L'acquis est-il conservé ?                              |
| Arrêt (X)               | Quand le travail doit-il cesser ?                       |

Chaque critère DEVRAIT porter identifiant, attente, contrôle, oracle, risque, statut et preuve.

## 5. Qualité d'une preuve

Évaluer : pertinence au critère · indépendance de l'oracle · reproductibilité · sensibilité aux
fautes (le contrôle échoue-t-il si on casse le comportement ?) · couverture des limites ·
représentativité des données et de la charge · limites et biais déclarés.

## 6. Dossier minimal de preuve

Selon le risque, une preuve précise : (1) l'identifiant de l'exigence ou du risque ; (2) la version
contrôlée ; (3) les données et conditions d'exécution ; (4) le résultat attendu et son oracle ;
(5) le résultat observé ; (6) le statut et les écarts ; (7) la décision et la boucle choisie ;
(8) les limites de la preuve. Gabarit : `assets/EVIDENCE-RECORD.template.md`.

L'indépendance du contrôle n'exige pas toujours une autre personne ; elle exige **au minimum** que
le critère ne soit pas déduit du résultat que le code vient de produire.

## 7. Décisions, compromis et arrêt

Toute décision importante DEVRAIT préciser : options considérées · critères de choix · décision et
justification · conséquences favorables **et** défavorables · preuves associées · conditions de
réexamen. Une décision structurante PEUT être consignée dans une ADR ; une nouvelle décision
DEVRAIT superséder l'ancienne, jamais la réécrire silencieusement.

## 8. Anti-règles

PICCIA NE DOIT PAS servir à : accumuler des contrôles sans lien avec un risque ; tout tester à la
fin ; écrire l'oracle depuis le résultat ; affaiblir une exigence pour faire passer un test ;
confondre correction et ajout ; optimiser sans baseline ou avec une métrique non représentative ;
poursuivre Improve malgré des gains nuls ; ajouter pour perpétuer le cycle ; masquer un compromis ;
déclarer la valeur prouvée sans observation.

## 9. Forme condensée

```text
Planifier le résultat et ses preuves.
Implémenter le plus petit incrément testable.
Contrôler en continu, y compris les tests et les métriques.
Corriger la cause dans la plus petite boucle compétente.
Améliorer seulement depuis une baseline contrôlée.
Ajouter seulement si la valeur justifie un nouveau périmètre.
Recontrôler après chaque changement.
Livrer, observer, maintenir ou arrêter selon les preuves.
```

## 10. Évolution du référentiel

Le référentiel est lui-même soumis à PICCIA : observer son usage, identifier les règles inutiles ou
manquantes, corriger les ambiguïtés (la double numérotation du §0 en est une), et n'ajouter une règle
que si un problème réel la justifie. Une nouvelle version conserve ses décisions et leurs preuves.
