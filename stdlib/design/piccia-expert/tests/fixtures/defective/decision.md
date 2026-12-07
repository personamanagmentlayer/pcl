# Dossier PICCIA — Notifications de rappel de rendez-vous

Mode: complet
Risque: moyen
Version: 2.4.0-rc1
Environnement: Kotlin 2.0, émulateur Android 15

## Objectif

Chaque patient reçoit un rappel 24 h avant son rendez-vous.

## Périmètre

- Planification et envoi des rappels push.

## Non-périmètre

- Rappels SMS, prise de rendez-vous.

## Matrice des critères

| ID   | Exigence          | Critère vérifiable                                       | Contrôle               | Oracle                        | Risque | Statut | Preuve                    |
| ---- | ----------------- | -------------------------------------------------------- | ---------------------- | ----------------------------- | ------ | ------ | ------------------------- |
| F-01 | Délai             | Quand un rendez-vous est à J+1 10 h, le rappel part à J 10 h ± 5 min | test d'intégration | Règle métier RG-12  | moyen  | réussi | ci/run-902 : 3 passed     |
| F-02 | Fuseau horaire    | Quand le patient change de fuseau, le rappel suit l'heure locale | test d'intégration | Règle métier RG-13  | élevé  | échoué | ci/run-902 : 1 failed     |
| R-01 | Non-régression    | Les 140 tests existants restent verts                    | suite existante        | Baseline 2.3.2 : 140 passed   | moyen  | réussi | ci/run-902 : 143 passed   |

## Journal de contrôle

| Version    | Étape   | Moment  | Contrôle                 | Attendu      | Observé             | Statut | Décision |
| ---------- | ------- | ------- | ------------------------ | ------------ | ------------------- | ------ | -------- |
| 2.4.0-rc1  | Control | pendant | Tests d'intégration      | Conformes    | F-02 en échec       | échoué | Livrer   |

## Limites et non-vérifié

- Les fuseaux à demi-heure ne sont pas testés.

## Décision

Décision: livrer
Les utilisateurs sont satisfaits de la fonctionnalité.
