# Exemples

_Quatre cas logiciels, le renvoi vers les cas non logiciels, et la règle de choix du niveau de
détail. Le premier cas est exécutable dans `examples/panier/` ; ses chiffres ont été rejoués, pas
recopiés._

## 1. Calculateur de panier — le cycle complet

**Objectif** : total exact au centime, remise, livraison standard ou express, interface JSON.
**Risque** : élevé (argent, défaut silencieux possible). **Mode** : complet.

**Plan et contrôle du Plan.** Trois ambiguïtés levées avant tout calcul — et devenues oracles :

| Question                                                     | Décision                         |
| ------------------------------------------------------------ | -------------------------------- |
| Le seuil de gratuité s'applique-t-il avant ou après remise ? | Après remise                     |
| Comment arrondir une remise à exactement un demi-centime ?   | ROUND_HALF_UP                    |
| Une remise de 100 % supprime-t-elle la livraison ?           | Non, la règle de livraison reste |

**Déroulé.**

| Étape                  | Action                                                          | Preuve                                 | Décision                         |
| ---------------------- | --------------------------------------------------------------- | -------------------------------------- | -------------------------------- |
| Plan                   | Règles métier, contrat JSON                                     | Revue des ambiguïtés                   | Implement                        |
| Implement V1           | Prototype flottant minimal                                      | 6 tests : 3 réussis, 3 échoués         | Correct                          |
| Control                | Arrondi 106 au lieu de 107 ; panier vide et quantité 0 acceptés | Écarts reproductibles                  | Correct ciblé                    |
| Correct V2             | Centimes entiers, `Decimal`, validation                         | 14/14                                  | Baseline conforme                |
| Control continu V2     | Appel CLI réel, panier vide                                     | Code 1 et traceback                    | Improve                          |
| Improve V3             | Erreurs JSON, codes de sortie explicites                        | E2E réussis ; calcul inchangé          | Accepté                          |
| Add                    | Option express proposée                                         | Valeur simple, compatibilité à définir | Accord → Plan                    |
| Plan de l'ajout        | +600 c, défaut `false`, booléen strict                          | Critères et non-régression écrits      | Implement                        |
| Implement / Control V4 | Express ajouté                                                  | 25/25                                  | Méta-contrôle                    |
| Control du Control     | 4 mutants ciblés                                                | 4/4 tués par une assertion             | Preuve renforcée, non exhaustive |
| Stop                   | Processus CLI réels sur succès et erreurs                       | Sorties et codes conformes             | Arrêt du prototype               |

**Leçon de méta-contrôle** (survenue en rejouant le cas pour ce skill) : la première version du
mutant d'arrondi n'importait pas `ROUND_DOWN` ; la suite échouait par `NameError`. Le mutant
paraissait détecté ; il ne prouvait rien. Un instrument de contrôle se contrôle.

**Limites** : pas de fiscalité, devises, paiement ni sécurité réseau ; 500 paniers aléatoires ne
sont pas une preuve formelle ; 4 mutants ne sont pas un score de mutation ; aucune observation réelle.
**Décision** : arrêter à ce périmètre ; une nouvelle itération partira d'un besoin observé.

Dossier : `examples/panier/PICCIA.md` · code et tests : `examples/panier/`.

## 2. Équité des arrondis — quand des tests verts ne suffisent pas

Un moteur de partage de dépenses attribuait toujours les centimes indivisibles aux premiers
participants. Les tests de conservation (somme des parts = total) et de déterminisme passaient. Un
contrôle **d'équité** a montré un biais cumulé sur des dépenses répétées.

Boucle : **Control → Plan → Implement → Control**.

- Control : biais mis en évidence sur 1 000 dépenses simulées.
- Plan : ajout d'un critère d'équité (`Q-01` : écart de restes ≤ 1 centime entre participants).
- Implement : rotation déterministe des restes.
- Control : exemples, propriétés aléatoires, nouveau benchmark.

La rotation a **coûté de la performance**. Le compromis est écrit dans le bilan au lieu de ne
présenter que le meilleur chiffre.

**Leçon** : des tests verts prouvent les propriétés contrôlées. Control doit chercher les attributs
de qualité non couverts — ici, l'équité — et ses propres angles morts.

## 3. Correction de bug par un agent

**Demande** : « Corriger le calcul de remise sans changer l'API. »

**Bonne exécution**

1. Lire la spec et les conventions du dépôt.
2. Plan court : périmètre (`discount_cents`), invariant (API inchangée), critère de correction,
   non-régression.
3. Reproduire le bug avec une entrée précise ; constater l'échec **pour la bonne raison**.
4. Corriger au minimum.
5. Test ciblé, puis suite adaptée, puis diff du schéma d'API.
6. Relire le diff : rien hors périmètre.
7. Présenter les preuves exécutées **et** les contrôles non disponibles.

**Mauvaise exécution** : réécrire tout le module ; modifier le test pour accepter le résultat
fautif ; ajouter une fonctionnalité de coupon non demandée ; déclarer « tout fonctionne » après
avoir seulement écrit les tests.

Dossier conforme correspondant : `tests/fixtures/clean/correctif-api.md`.

## 4. Décision architecturale avec ADR

**Contexte** : synchronisation périodique ou événements temps réel ; plusieurs composants touchés ;
coûteux à reverser (porte à sens unique → risque élevé).

1. Plan : critères de latence, coût, fiabilité, complexité, réversibilité.
2. ADR : options comparées, décision, conséquences favorables **et** défavorables, conditions de
   réexamen.
3. Implement : pilote limité.
4. Control : mesurer les critères, vérifier les conséquences annoncées.
5. Improve : optimiser si le choix reste valide.
6. Observe : effets réels.
7. Nouvelle ADR qui **supersède** l'ancienne si les hypothèses changent.

PICCIA ne décide pas de l'architecture à la place de l'équipe ; il impose critères, preuves et
mémoire du choix.

## 5. Cas non logiciels

Budget, apprentissage, déménagement, cuisine, recherche d'emploi, rénovation : voir
`hors-logiciel.md` §3. Dossier complet audité : `examples/apprentissage/PICCIA.md`.

## 6. Choisir le niveau de détail

| Situation                                         | Niveau                                          |
| ------------------------------------------------- | ----------------------------------------------- |
| Action triviale et réversible                     | Une phrase de critère et un contrôle exécuté    |
| Bug local ou petite amélioration                  | Plan court et journal bref                      |
| Fonctionnalité, interface, risque moyen           | Matrice, preuves reproductibles, E2E            |
| Décision structurante, risque élevé, irréversible | Spec, ADR, méta-contrôle, observation renforcée |

Le niveau de documentation ne doit jamais devenir l'objectif principal.
