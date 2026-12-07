# Dossier PICCIA — <titre du travail>

<!--
Format lisible par `scripts/audit_piccia.py`. Règles de forme :
- les lignes « Clé: valeur » de l'en-tête sont lues telles quelles ;
- les sections sont reconnues par leur titre de niveau 2 (accents et casse indifférents) ;
- les tableaux sont des tableaux Markdown ; l'ordre des colonnes est libre, leurs noms ne le sont pas ;
- une cellule vide, « - », « à renseigner » ou « TODO » compte comme vide.
Supprimer ce commentaire une fois le dossier commencé.
-->

Mode: complet            <!-- léger | complet -->
Risque: moyen            <!-- faible | moyen | élevé -->
Version: v1              <!-- version, commit ou date de l'objet contrôlé -->
Environnement: <OS, runtime, données, graine…>

## Objectif

<Résultat utile et observable, pour qui. Une à trois phrases. Pas de solution technique ici.>

## Périmètre

- <ce qui est inclus>

## Non-périmètre

- <ce qui est explicitement exclu — c'est ce qui empêche Correct et Improve de devenir des Add>

## Matrice des critères

| ID   | Exigence           | Critère vérifiable                         | Contrôle                 | Oracle                         | Risque | Statut | Preuve |
| ---- | ------------------ | ------------------------------------------ | ------------------------ | ------------------------------ | ------ | ------ | ------ |
| F-01 | <règle métier>     | <Quand X, le système produit Y>            | <test, revue, mesure…>   | <source de vérité de Y>        | moyen  | prévu  |        |
| L-01 | <cas limite>       | <valeur frontière → comportement attendu>  | <test de frontière>      | <règle écrite, calcul manuel>  | élevé  | prévu  |        |
| E-01 | <entrée invalide>  | <erreur typée, aucun effet de bord>        | <test d'erreur>          | <contrat d'interface>          | moyen  | prévu  |        |
| R-01 | Non-régression     | <comportement existant conservé>           | <suite existante>        | <baseline v0>                  | élevé  | prévu  |        |
| X-01 | Arrêt              | <condition qui met fin au travail>         | <revue de décision>      | <budget, seuil>                | faible | prévu  |        |

<!--
Préfixes d'ID conseillés : F fonctionnel · I interface · D données · C compatibilité · S sécurité ·
Y fiabilité · P performance · Q équité · U utilisabilité · M maintenabilité · O observabilité ·
L limite · E erreur · R régression · X arrêt.
Statuts autorisés : prévu · écrit · exécuté · réussi · échoué · non exécutable · non vérifié.
Un statut « exécuté », « réussi » ou « échoué » exige une preuve : un chemin de rapport, une sortie,
un identifiant de run CI, une capture. Une commande seulement rédigée n'est pas une preuve.
-->

## Journal de contrôle

| Version | Étape     | Moment  | Contrôle                         | Attendu                      | Observé | Statut | Décision  |
| ------- | --------- | ------- | -------------------------------- | ---------------------------- | ------- | ------ | --------- |
| v1      | Plan      | pendant | Revue des ambiguïtés et pré-mortem | Aucun critère essentiel implicite |         | prévu  |           |
| v1      | Implement | pendant | Tests ciblés F-01                | F-01 conforme                |         | prévu  |           |
| v1      | Control   | après   | Suite complète + non-régression R-01 | Tout conforme            |         | prévu  |           |

<!--
Étapes : Plan · Implement · Control · Correct · Improve · Add · Deliver · Observe · Stop.
Moments : avant · pendant · après.
Toute ligne qui recontrôle un changement cite l'ID de ce changement (ex. « recontrôle CH-01 »).
-->

## Changements

| ID   | Type    | Motif | Cause | Baseline | Métrique et seuil | Reproduction | Régression | Accord |
| ---- | ------- | ----- | ----- | -------- | ----------------- | ------------ | ---------- | ------ |

<!--
Un changement par ligne. Type : Correct · Improve · Add.
- Correct : Cause (exigence, conception, implémentation, test, mesure, environnement), Reproduction
  et Régression obligatoires.
- Improve : Baseline et « Métrique et seuil » obligatoires, définis AVANT le changement.
- Add : Accord obligatoire (qui, quand) ; une ligne Plan du journal doit citer l'ID.
Chaque changement doit être cité par au moins une ligne Control du journal (recontrôle).
-->

## Limites et non-vérifié

- <comportement non couvert par une preuve, et pourquoi>
- <contrôle non exécutable : cause et impact>

## Décision

Décision: continuer      <!-- continuer | corriger | replanifier | livrer | observer | maintenir | arrêter -->
Risques acceptés: <risque — accepté par qui>
Signaux d'observation: <signal réel à surveiller après livraison, seuil, propriétaire>
Prochaine boucle: <Plan | Correct | Improve | Add | Deliver / Observe | Stop>
