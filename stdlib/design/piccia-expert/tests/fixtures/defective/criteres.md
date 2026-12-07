# Dossier PICCIA — Formulaire d'inscription

Mode: complet
Risque: faible
Version: v1
Environnement: Node 22, Chrome 130

## Objectif

Permettre à un visiteur de créer un compte en moins de deux minutes.

## Périmètre

- Formulaire, validation, création du compte.

## Non-périmètre

- Connexion sociale, récupération de mot de passe.

## Matrice des critères

| ID   | Exigence           | Critère vérifiable                                | Contrôle            | Oracle                  | Risque | Statut      | Preuve |
| ---- | ------------------ | ------------------------------------------------- | ------------------- | ----------------------- | ------ | ----------- | ------ |
| F-01 | Création du compte | Quand le formulaire est valide, un compte est créé | test e2e inscription |                         | moyen  | prévu       |        |
| F-02 | Validation e-mail  | Une adresse sans « @ » est refusée                 |                     | RFC 5322 simplifiée     | moyen  | prévu       |        |
| F-03 | Mot de passe       |                                                   | test unitaire       | Politique sécurité v2   | moyen  | prévu       |        |
| U-01 | Ergonomie          | Le formulaire est intuitif et convivial           | test utilisateur    | Grille d'ergonomie      | faible | prévu       |        |
| F-01 | Doublon            | Quand l'e-mail existe déjà, la création est refusée | test d'intégration | Contrat d'API v1        | moyen  | prévu       |        |
| F-04 | Consentement       | Quand la case n'est pas cochée, l'envoi est bloqué | test e2e             | Exigence RGPD interne   | moyen  | en revue    |        |
|      | Accessibilité      | Chaque champ possède un label associé             | audit axe            | WCAG 2.2 critère 1.3.1  | moyen  | prévu       |        |

## Journal de contrôle

| Version | Étape | Moment | Contrôle                 | Attendu                  | Observé | Statut | Décision  |
| ------- | ----- | ------ | ------------------------ | ------------------------ | ------- | ------ | --------- |
| v1      | Plan  | avant  | Revue des critères       | Aucune ambiguïté         | 2 trous | échoué | Plan      |

## Limites et non-vérifié

- Rien n'est encore exécuté.

## Décision

Décision: replanifier
Prochaine boucle: Plan
