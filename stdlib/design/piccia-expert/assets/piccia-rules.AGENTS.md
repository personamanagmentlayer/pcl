<!-- Bloc à coller dans CLAUDE.md ou AGENTS.md. Court à dessein : une règle noyée est ignorée.
     Ces règles sont des conseils ; les hooks (piccia-hooks.settings.json) sont l'application. -->

## PICCIA — règles de travail

- Pas d'implémentation sans critères écrits ; pas de critère sans contrôle ni oracle ; pas de « terminé » sans preuve exécutée.
- L'attendu d'un test vient de la spec ou d'un calcul indépendant, **jamais** de la sortie du code testé.
- Statuts : prévu · écrit · exécuté · réussi · échoué · non exécutable · non vérifié. Une commande rédigée n'est pas exécutée.
- Montrer la commande, le code de retour et la sortie pertinente au lieu d'affirmer le succès.
- Ne jamais modifier, sauter ou affaiblir un test pour obtenir du vert. Un test faux se signale et se corrige comme dispositif, avec justification.
- Correct (rétablir), Improve (même besoin, mieux) et Add (nouveau périmètre) restent séparés. Aucun Add sans accord explicite.
- Classer la cause d'un écart avant de corriger : exigence ou conception → retour au plan, pas de correctif local.
- Recontrôler après tout changement, y compris d'un test ou d'une mesure.
- Échec d'outil, de réseau ou de permission = limite de preuve, pas défaut du produit : l'écrire.
- S'arrêter et demander : exigence contradictoire, permission manquante, secrets, production, extension de périmètre, preuve impossible.
- Dossier : `PICCIA.md` (ou l'artefact du projet qui en tient lieu) ; vérifier avec `python <chemin-du-skill>/scripts/audit_piccia.py PICCIA.md`.
