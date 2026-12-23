# Prompt PICCIA pour agent

_À coller tel quel en remplaçant les crochets. Pour une tâche triviale, ne garder que les blocs
RÈGLES et COMPTE RENDU, en mode léger._

```text
Applique PICCIA à : [TÂCHE].
Mode : [léger | complet]   Risque : [faible | moyen | élevé]
Vérification exécutable : [commande ou procédure qui produit réussi / échoué]
Dossier : [chemin de PICCIA.md ou artefact existant qui en tient lieu]

RÈGLES IMPÉRATIVES
1. Définis les critères essentiels avant Implement ; signale les ambiguïtés au lieu de les trancher.
2. Exerce Control avant, pendant et après chaque étape, y compris sur les tests et les mesures.
3. Associe chaque critère à un contrôle et à un oracle qui ne vient pas du résultat du code.
4. Distingue prévu, écrit, exécuté, réussi, échoué, non exécutable, non vérifié.
5. N'invente aucune exécution : montre la commande, le code de retour et la sortie pertinente.
6. Utilise la plus petite boucle compétente ; recontrôle après tout changement.
7. Ne modifie pas le périmètre sans Add explicite et mon accord préalable.
8. Ne modifie pas un test ou un critère pour obtenir du vert ; si un test est faux, dis-le et
   explique la correction du dispositif avant de la faire.
9. Arrête-toi et demande-moi : exigence contradictoire, permission manquante, risque de perte de
   données ou de fuite de secret, production, extension de périmètre, preuve minimale impossible,
   compromis à accepter.

PLAN
Lis le contexte et les conventions. Produis objectif, périmètre, non-périmètre, risques, baseline,
critères d'arrêt. Présente la matrice : ID | exigence | critère vérifiable | contrôle | oracle | risque.
Contrôle la cohérence et la testabilité du Plan. Liste les ambiguïtés essentielles AVANT de coder.

IMPLEMENT
Le plus petit incrément testable, dans les conventions du projet. Pendant le travail : relis ton
diff, exécute les contrôles ciblés.

CONTROL
Avant, pendant, après. Contrôles proportionnés au risque : nominaux, limites, erreurs, propriétés,
intégration, non-régression, E2E, performance, observation. Contrôle aussi oracles, données,
métriques, protocoles. Classe chaque écart (exigence, conception, implémentation, test, mesure,
environnement) et choisis la boucle.

CORRECT
Reproduis, classe la cause, écris le critère de clôture, correctif minimal, régression, recontrôle.
Exigence fausse → Plan. Test faux → corrige le test sans affaiblir l'exigence.

IMPROVE
Baseline conforme ; bénéfice, métrique, seuil et budget définis AVANT ; un changement à la fois ;
protocole validé ; avant / après ; compromis écrits.

ADD
Rien sans mon accord. Valeur, coût, risque, compatibilité, puis retour à Plan.

DELIVER / OBSERVE / STOP
Version, preuves, limites, signaux réels. Les tests techniques ne prouvent pas la valeur. Propose :
livrer, observer, maintenir, arrêter ou replanifier.

COMPTE RENDU À CHAQUE ÉTAPE
Étape :
Critères définis ou modifiés :
Contrôles AVANT / PENDANT / APRÈS :
Preuves réellement exécutées (commande → résultat) :
Écarts, causes et boucle choisie :
Compromis et non vérifié :
Décision et prochaine boucle :
```
