# Dossier PICCIA — Calculateur de panier (remise, livraison standard ou express)

Mode: complet
Risque: élevé
Version: V4 (cart_final.py, test_final_unit.py, test_final_e2e.py, mutants.py de ce répertoire)
Environnement: Python 3.13 (rejoué le 2026-10-24) et 3.10, bibliothèque standard seule, graine 20261024

## Objectif

Calculer le total d'un panier exact au centime et l'exposer par une interface JSON simple
(stdin → stdout), avec des erreurs exploitables par un programme appelant.

## Périmètre

- Sous-total, remise en pourcentage, livraison standard, option express.
- Contrat CLI : JSON en entrée, JSON en sortie, codes de sortie 0 et 2, stderr vide.

## Non-périmètre

- Paiement, taxes, devises multiples, persistance, stocks, interface graphique.
- Exécution en production et observation d'utilisateurs réels.

## Matrice des critères

| ID   | Exigence              | Critère vérifiable                                                                                       | Contrôle                                     | Oracle                                           | Risque | Statut      | Preuve                                                             |
| ---- | --------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------ | ------ | ----------- | ------------------------------------------------------------------ |
| F-01 | Calcul exact          | Le sous-total est la somme entière en centimes de prix × quantité                                        | test_nominal, test_multiple_items            | Calcul manuel : 12,50 × 2 = 2 500 c              | élevé  | réussi      | unittest 25/25 OK (2026-10-24)                                     |
| F-02 | Arrondi de la remise  | Quand 10 % s'applique à 1 065 c, la remise vaut 107 c (ROUND_HALF_UP)                                    | test_half_up_rounding + E2E                  | Décision de Plan n° 2, calcul manuel 106,5 → 107 | élevé  | réussi      | unittest 25/25 OK ; mutant arrondi-inferieur tué                   |
| F-03 | Seuil après remise    | Quand le net après remise vaut 4 999 c, la livraison standard vaut 490 c                                 | test_threshold_is_applied_after_discount     | Décision de Plan n° 1                            | élevé  | réussi      | unittest 25/25 OK ; mutant seuil-avant-remise tué                  |
| L-01 | Frontière du seuil    | Quand le net vaut exactement 5 000 c, la livraison standard vaut 0 c                                     | test_exactly_fifty_after_discount            | Règle « < 50,00 € » écrite en Plan               | élevé  | réussi      | unittest 25/25 OK                                                  |
| L-02 | Remise de 100 %       | Quand la remise vaut 100 %, la livraison standard reste due                                              | test_full_coupon_still_has_standard_shipping | Décision de Plan n° 3                            | moyen  | réussi      | unittest 25/25 OK                                                  |
| E-01 | Entrées invalides     | Panier vide, quantité ≤ 0 ou fractionnaire, prix ≤ 0 ou à 3 décimales, remise hors [0, 100] sont refusés | 8 tests d'erreur                             | Règles fonctionnelles §2.2                       | élevé  | réussi      | unittest 25/25 OK ; mutant panier-vide-accepte tué                 |
| I-01 | Contrat CLI — succès  | Code 0, stderr vide, JSON avec les 4 champs `*_cents`                                                    | 4 tests E2E en sous-processus réel           | Contrat d'interface §2.3                         | moyen  | réussi      | unittest E2E 6/6 OK ; 3 appels manuels code 0                      |
| I-02 | Contrat CLI — erreurs | Code 2, stderr vide, JSON `error.code` + `error.message`, aucune traceback                               | 3 tests E2E en sous-processus réel           | Contrat d'interface §2.3                         | moyen  | réussi      | appels manuels `{not-json` et panier vide : code 2, stderr 0 octet |
| C-01 | Compatibilité express | Sans champ `express`, le résultat est identique à `express: false`                                       | test_express_defaults_to_false               | Critère d'ajout A-1                              | élevé  | réussi      | unittest 25/25 OK                                                  |
| F-04 | Option express        | `express: true` ajoute exactement 600 c, même si la standard est gratuite                                | 2 tests unitaires + 1 E2E                    | Critère d'ajout A-2, A-4                         | moyen  | réussi      | unittest 25/25 OK ; mutant express-ignore tué                      |
| P-01 | Propriétés            | Sur 500 paniers aléatoires, chaque champ égale un recalcul indépendant                                   | test_randomized_cart_properties              | Recalcul écrit séparément dans le test           | élevé  | réussi      | unittest 25/25 OK, graine 20261024                                 |
| R-01 | Non-régression        | Après chaque version, toute la suite précédente reste verte                                              | suite complète rejouée à V2, V3, V4          | Baseline V2 : 14/14                              | élevé  | réussi      | V4 : 25/25 OK                                                      |
| O-01 | Valeur réelle         | Un intégrateur appelle la CLI sans lire le code                                                          | observation d'usage                          | Retour d'un utilisateur réel                     | moyen  | non vérifié | Aucune observation réalisée                                        |

## Journal de contrôle

| Version | Étape     | Moment  | Contrôle                                                  | Attendu                                 | Observé                                               | Statut | Décision       |
| ------- | --------- | ------- | --------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------- | ------ | -------------- |
| V0      | Plan      | pendant | Revue des ambiguïtés : seuil, arrondi, remise 100 %       | Aucun critère essentiel implicite       | 3 questions ouvertes, 3 décisions écrites             | réussi | Implement      |
| V1      | Implement | pendant | 6 tests ciblés sur le prototype flottant                  | 6/6                                     | 3/6 : arrondi 106, panier vide et quantité 0 acceptés | échoué | Correct        |
| V2      | Correct   | avant   | Reproduction CH-01 sur les 3 écarts                       | 3 échecs reproductibles                 | 3 échecs reproduits                                   | échoué | Correct        |
| V2      | Control   | après   | Recontrôle CH-01 : 14 tests calcul et validation          | 14/14                                   | 14/14                                                 | réussi | Baseline       |
| V2      | Control   | pendant | Appel CLI réel avec panier vide                           | Erreur exploitable                      | Code 1 et traceback                                   | échoué | Improve        |
| V3      | Improve   | avant   | Baseline CH-02 : sorties d'erreur V2 enregistrées         | Mesure avant changement                 | Code 1, traceback sur stdout                          | réussi | Improve        |
| V3      | Control   | après   | Recontrôle CH-02 : 4 E2E + 14 tests de calcul             | 18/18, prix inchangés                   | 18/18                                                 | réussi | Accepter CH-02 |
| V3      | Add       | avant   | Proposition CH-03 (express) : valeur, coût, compatibilité | Accord explicite                        | Accordé                                               | réussi | Plan           |
| V3      | Plan      | avant   | Plan de CH-03 : +600 c, défaut false, booléen strict      | Critères C-01, F-04 écrits              | Écrits                                                | réussi | Implement      |
| V4      | Control   | après   | Recontrôle CH-03 : anciens + nouveaux tests               | 25/25                                   | 25/25                                                 | réussi | Méta-contrôle  |
| V4      | Control   | après   | Mutation : 4 mutants ciblés (mutants.py)                  | 4/4 tués par une assertion              | 4/4 tués par une assertion                            | réussi | Deliver        |
| V4      | Control   | après   | Méta-contrôle du mutant d'arrondi lui-même                | Tué par une assertion, pas par un crash | 1re version tuée par NameError : mutant corrigé       | réussi | Corriger outil |

## Changements

| ID    | Type    | Motif                                     | Cause          | Baseline              | Métrique et seuil                                                | Reproduction         | Régression                        | Accord                      |
| ----- | ------- | ----------------------------------------- | -------------- | --------------------- | ---------------------------------------------------------------- | -------------------- | --------------------------------- | --------------------------- |
| CH-01 | Correct | Arrondi flottant faux, validation absente | implémentation | V1                    | -                                                                | 3 tests rouges en V1 | 8 tests d'erreur + test d'arrondi | -                           |
| CH-02 | Improve | Traceback et code 1 sur entrée invalide   | -              | V2 (sorties d'erreur) | Code de sortie 2 sur 100 % des erreurs, 0 traceback, stderr vide | -                    | 14 tests de calcul rejoués        | -                           |
| CH-03 | Add     | Livraison express                         | -              | V3                    | -                                                                | -                    | Anciens tests rejoués             | Demandeur, avant Plan de V3 |

## Limites et non-vérifié

- O-01 non vérifié : aucun utilisateur réel n'a appelé la CLI ; aucune valeur commerciale n'est démontrée.
- 500 paniers aléatoires ne sont pas une preuve formelle ; 4 mutants tués ne mesurent pas un score de mutation.
- Fiscalité, devises, paiement et sécurité d'un service réseau sont hors périmètre et non contrôlés.
- Aucune mesure de performance : CH-02 est une amélioration qualitative de contrat, pas de vitesse.

## Décision

Décision: arrêter
Risques acceptés: O-01 — prototype arrêté sans observation réelle, choix du demandeur
Signaux d'observation: si repris, taux de réponses code 2 par code d'erreur et questions d'intégration
Prochaine boucle: Stop — une nouvelle itération partira d'un besoin observé, pas d'un ajout pour prolonger le cycle
