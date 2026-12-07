# Dossier PICCIA — Correction du calcul de remise sans changer l'API

Mode: complet
Risque: moyen
Version: commit 4f2a9c1 (branche fix/remise-arrondi)
Environnement: Python 3.12.4, Ubuntu 24.04, pytest 8.3.2, graine 20261024

## Objectif

Les clients qui appliquent un coupon reçoivent une remise arrondie au centime le plus proche
(demi-centime vers le haut), comme l'exige la spécification tarifaire v3 §4.2.

## Périmètre

- Fonction `discount_cents` du module `pricing`.
- Test de reproduction et de régression associés.

## Non-périmètre

- Signature et format de réponse de l'API `/quote` (inchangés).
- Règles de livraison, taxes, nouveaux types de coupon.

## Matrice des critères

| ID   | Exigence                 | Critère vérifiable                                        | Contrôle                         | Oracle                                   | Risque | Statut      | Preuve                                    |
| ---- | ------------------------ | --------------------------------------------------------- | -------------------------------- | ---------------------------------------- | ------ | ----------- | ----------------------------------------- |
| F-01 | Arrondi de la remise     | Quand le sous-total vaut 1065 et le coupon 10 %, la remise vaut 107 | test_half_up_rounding            | Spec tarifaire v3 §4.2, calcul manuel    | élevé  | réussi      | ci/run-8812 : 1 passed                    |
| L-01 | Demi-centime exact       | Quand la remise brute vaut x,5 centimes, elle est arrondie vers le haut | test paramétré sur 6 frontières  | Spec v3 §4.2, table de valeurs relue     | élevé  | réussi      | ci/run-8812 : 6 passed                    |
| I-01 | API inchangée            | Le schéma OpenAPI de `/quote` est identique à la baseline | diff du schéma généré            | openapi.yaml de la version 2.7.0         | moyen  | réussi      | ci/run-8812 : schema-diff vide            |
| R-01 | Non-régression           | Les 212 tests existants restent verts                     | suite complète                   | baseline main@9b1e0d2 : 212 passed       | élevé  | réussi      | ci/run-8812 : 218 passed, 0 failed        |
| O-01 | Effet en production      | Aucun ticket « remise erronée » sur 14 jours              | suivi support                    | Tickets taggés « pricing » avant / après | moyen  | non vérifié | Livraison pas encore faite                |

## Journal de contrôle

| Version | Étape     | Moment  | Contrôle                                   | Attendu                         | Observé                       | Statut | Décision    |
| ------- | --------- | ------- | ------------------------------------------ | ------------------------------- | ----------------------------- | ------ | ----------- |
| 9b1e0d2 | Plan      | avant   | Lecture spec v3 §4.2, conventions du dépôt | Règle d'arrondi explicite       | ROUND_HALF_UP écrit en §4.2   | réussi | Implement   |
| 9b1e0d2 | Correct   | avant   | Reproduction CH-01 par test F-01           | Échec : 106 au lieu de 107      | AssertionError 106 != 107     | échoué | Correct     |
| 4f2a9c1 | Correct   | pendant | Revue du diff CH-01 (1 fichier, 4 lignes)  | Aucune modification hors pricing | 1 fichier touché             | réussi | Continuer   |
| 4f2a9c1 | Control   | après   | Recontrôle CH-01 : F-01, L-01, R-01, I-01   | Tout conforme                   | 218 passed, schema-diff vide  | réussi | Livrer      |

## Changements

| ID    | Type    | Motif                         | Cause          | Baseline   | Métrique et seuil | Reproduction                 | Régression                       | Accord |
| ----- | ------- | ----------------------------- | -------------- | ---------- | ----------------- | ---------------------------- | -------------------------------- | ------ |
| CH-01 | Correct | Remise de 106 au lieu de 107  | implémentation | 9b1e0d2    | -                 | test_half_up_rounding rouge  | L-01 ajouté (6 frontières)       | -      |

## Limites et non-vérifié

- O-01 non vérifié : aucun signal de production avant livraison.
- Les coupons supérieurs à 100 % ne sont pas couverts ; ils sont refusés en amont (hors périmètre).

## Décision

Décision: livrer
Risques acceptés: O-01 — observation après livraison, acceptée par la responsable produit
Signaux d'observation: tickets support taggés « pricing », seuil 0 sur 14 jours, propriétaire équipe paiement
Prochaine boucle: Deliver / Observe
