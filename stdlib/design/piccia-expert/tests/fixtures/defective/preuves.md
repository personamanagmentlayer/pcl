# Dossier PICCIA — Export CSV des factures

Mode: complet
Risque: moyen

## Objectif

Un comptable exporte les factures d'un mois en CSV importable dans son logiciel.

## Périmètre

- Export CSV, encodage, séparateur.

## Non-périmètre

- Export PDF, planification des exports.

## Matrice des critères

| ID   | Exigence              | Critère vérifiable                                      | Contrôle                | Oracle                                   | Risque | Statut         | Preuve                         |
| ---- | --------------------- | ------------------------------------------------------- | ----------------------- | ---------------------------------------- | ------ | -------------- | ------------------------------ |
| F-01 | Colonnes              | Le fichier contient exactement les 9 colonnes du contrat | test d'export           | Contrat d'import du logiciel v4          | moyen  | réussi         |                                |
| F-02 | Encodage              | Quand une raison sociale contient « é », elle est conservée | test d'encodage       | Spécification UTF-8 avec BOM             | moyen  | réussi         | Le test devrait passer         |
| F-03 | Séparateur            | Le séparateur est « ; »                                  | test de format          | Contrat d'import du logiciel v4          | moyen  | réussi         | `pytest tests/test_export.py`  |
| F-04 | Montants              | Chaque montant a exactement 2 décimales                  | test de montants        | La sortie actuelle de la fonction export | élevé  | réussi         | ci/run-311 : 4 passed          |
| I-01 | Import réel           | Le fichier s'importe sans erreur dans le logiciel        | import manuel           | Rapport d'import du logiciel             | élevé  | non exécutable | bloqué                         |
| R-01 | Non-régression        | Les 80 tests existants restent verts                     | suite existante         | Baseline v3 : 80 passed                  | moyen  | réussi         | ci/run-311 : 84 passed         |

## Journal de contrôle

| Version | Étape     | Moment  | Contrôle             | Attendu             | Observé | Statut | Décision  |
| ------- | --------- | ------- | -------------------- | ------------------- | ------- | ------ | --------- |
| v4      | Implement | pendant | Tests ciblés F-01    | 9 colonnes          |         | réussi | Continuer |
| v4      | Control   | après   | Suite complète       | Tout conforme       | 84 passed | réussi | Corriger |

## Limites et non-vérifié

- I-01 non exécuté.

## Décision

Décision: corriger
Prochaine boucle: Correct
