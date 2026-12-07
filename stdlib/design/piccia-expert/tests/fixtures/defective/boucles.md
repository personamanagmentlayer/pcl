# Dossier PICCIA — Moteur de partage des dépenses

Mode: complet
Risque: élevé
Version: v7
Environnement: Go 1.23, Linux amd64

## Objectif

Répartir chaque dépense entre participants au centime près, sans biais systématique.

## Périmètre

- Algorithme de répartition et ses tests.

## Non-périmètre

- Conversion de devises, interface mobile.

## Matrice des critères

| ID   | Exigence      | Critère vérifiable                                       | Contrôle             | Oracle                          | Risque | Statut | Preuve                |
| ---- | ------------- | -------------------------------------------------------- | -------------------- | ------------------------------- | ------ | ------ | --------------------- |
| F-01 | Conservation  | La somme des parts est égale au montant de la dépense    | test de propriétés   | Égalité arithmétique            | élevé  | réussi | ci/run-77 : 1 passed  |
| Q-01 | Équité        | Sur 1 000 dépenses, l'écart de restes entre participants est ≤ 1 centime | benchmark d'équité | Calcul manuel sur 3 cas  | élevé  | réussi | ci/run-77 : écart 1   |

## Journal de contrôle

| Version | Étape     | Moment    | Contrôle                  | Attendu         | Observé       | Statut | Décision  |
| ------- | --------- | --------- | ------------------------- | --------------- | ------------- | ------ | --------- |
| v7      | Recette   | après     | Tests F-01 et Q-01        | Conformes       | Conformes     | réussi | Continuer |
| v7      | Control   | plus tard | Benchmark de performance  | ≤ 2 ms          | 1,8 ms        | réussi | Continuer |

## Changements

| ID    | Type     | Motif                                  | Cause         | Baseline | Métrique et seuil | Reproduction                | Régression       | Accord     |
| ----- | -------- | -------------------------------------- | ------------- | -------- | ----------------- | --------------------------- | ---------------- | ---------- |
| CH-01 | Correct  | Centime perdu sur 3 participants       |               |          | -                 |                             |                  | -          |
| CH-02 | Correct  | Le seuil d'équité était mal défini     | exigence      | v6       | -                 | Cas 10 € / 3 reproduit      | test Q-01 ajouté | -          |
| CH-03 | Improve  | Accélérer la répartition               | -             |          | plus rapide       | -                           | -                | -          |
| CH-04 | Add      | Répartition au prorata des revenus     | -             | -        | -                 | -                           | -                | en attente |
| CH-05 | Refactor | Renommage des variables                | -             | -        | -                 | -                           | -                | -          |

## Limites et non-vérifié

- La charge réelle de production n'est pas reproduite.

## Décision

Décision: replanifier
Prochaine boucle: Plan
