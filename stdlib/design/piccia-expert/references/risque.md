# Risque, proportionnalité, maturité et adoption

_Comment régler la profondeur du dispositif — et comment introduire PICCIA dans une équipe sans
le transformer en bureaucratie. Règles G3, K6, §7 du référentiel ; vérifications `ST007`, `MC001`,
`MC002` et la logique « complet » du harnais._

## 1. Classer le risque

Le risque **ne se déduit pas de la taille du diff**. Quatre axes, notés 1 (bas) à 3 (haut) :

| Axe               | 1                                              | 2                                                             | 3                                                      |
| ----------------- | ---------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| **Impact**        | Cosmétique, interne, local                     | Plusieurs composants, données importantes, utilisateurs gênés | Argent, sécurité, données critiques, santé, légal      |
| **Probabilité**   | Code ou situation bien connus                  | Partiellement connus, quelques inconnues                      | Nouveau, complexe, beaucoup d'interactions             |
| **Détectabilité** | Un défaut serait vu immédiatement              | Vu après un délai ou par certains                             | Silencieux : faux montants, biais, fuite               |
| **Réversibilité** | Annulable en minutes (« porte à double sens ») | Annulable avec effort                                         | Irréversible ou très coûteux (« porte à sens unique ») |

**Profil** : le maximum de l'impact et de la réversibilité, relevé d'un cran si probabilité **et**
détectabilité valent 3. Un changement irréversible n'est jamais « faible ». L'incertitude élevée
(on ne sait pas noter un axe) compte comme un 3 jusqu'à ce qu'une exploration bornée la lève.

## 2. Profils et contrôles minimaux

| Profil     | Exemples                                                                               | Mode    | Contrôles minimaux                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Faible** | Libellé, log, renommage, recette de cuisine, rangement                                 | Léger   | Cas nominal + erreur principale + revue du résultat ; compte rendu de 3 lignes                                                                  |
| **Moyen**  | Fonctionnalité, interface, plusieurs modules, budget, déménagement                     | Complet | + cas limites, non-régression (`MC002`), propriétés si pertinent, intégration, preuve reproductible (`EV004`)                                   |
| **Élevé**  | Calcul financier, auth, migration de données, contrat cassant, rénovation structurelle | Complet | + contrôle du contrôle (`MC001`), oracle indépendant, E2E, injection de faute, revue humaine, observation renforcée, analyse du risque résiduel |

Ce sont des points de départ, pas des quotas. Un contrôle qui ne répond à aucun risque nommé se
retire (INV11).

## 3. Léger ou complet : les signaux

Passer en **complet** dès qu'un de ces signaux apparaît : plus d'une étape ou d'une session ; un
Improve ou un Add ; une livraison à des tiers ; une exigence de traçabilité ; risque ≥ moyen ; un agent
travaille sans surveillance. Rester en **léger** si l'on peut décrire le changement en une phrase,
l'annuler en une minute, et que personne d'autre n'en dépend.

Choisir le niveau de détail :

| Situation                                         | Niveau                                          |
| ------------------------------------------------- | ----------------------------------------------- |
| Action triviale et réversible                     | Une phrase de critère et un contrôle exécuté    |
| Bug local, petite amélioration                    | Plan court + journal bref                       |
| Fonctionnalité, interface, risque moyen           | Matrice, preuves reproductibles, E2E            |
| Décision structurante, risque élevé, irréversible | Spec, ADR, méta-contrôle, observation renforcée |

**La documentation n'est jamais l'objectif.** Si le dossier coûte plus que le changement, le mode
est mal choisi.

## 4. Niveaux de maturité

| Niveau              | Caractéristique                                              | Signe observable                                                           |
| ------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **1 Intention**     | Étapes nommées, critères implicites                          | « On a fait du PICCIA » sans matrice                                       |
| **2 Répétable**     | Critères et contrôles documentés                             | Une matrice par travail ; statuts parfois optimistes                       |
| **3 Continue**      | Control avant / pendant / après ; preuves traçables          | Journal avec des lignes « avant » et « pendant » ; harnais vert            |
| **4 Méta-contrôlé** | Tests et mesures eux-mêmes éprouvés                          | Mutation sur le code modifié ; protocoles validés                          |
| **5 Apprenant**     | Observation réelle, décisions révisées, référentiel amélioré | Signaux en production reliés aux critères ; règles retirées quand inutiles |

La maturité ne se mesure **pas** au nombre de documents.

## 5. Adoption : commencer par un pilote

Choisir un projet réel mais réversible, avec un critère mesurable et quelques cas limites. Ne pas
commencer par une transformation organisationnelle. Quatre temps :

1. Définir les critères et exécuter un contrôle ciblé.
2. Ajouter le journal des preuves et la non-régression.
3. Introduire le contrôle des instruments et la baseline d'amélioration.
4. Relier l'observation réelle et réviser les critères.

Observer pendant le pilote le **coût du processus** lui-même (temps de dossier, boucles inutiles) :
c'est une métrique de Control sur PICCIA.

## 6. Métriques du processus — avec prudence

Utiles pour **poser une question**, jamais pour récompenser :

| Métrique                                   | Question qu'elle aide à poser                   |
| ------------------------------------------ | ----------------------------------------------- |
| Défauts échappés vers la production        | Où nos contrôles sont-ils aveugles ?            |
| Taux de régression                         | Nos contrôles de non-régression détectent-ils ? |
| Délai entre signal et correction contrôlée | Où la boucle est-elle lente ?                   |
| Ambiguïtés levées avant Implement          | Plan fait-il son travail ?                      |
| Améliorations reversées                    | Nos protocoles de mesure sont-ils fiables ?     |
| Ajouts refusés ou différés                 | Add est-il vraiment facultatif ?                |
| Contrôles qui n'échouent jamais            | Sont-ils inutiles ou aveugles ?                 |
| Valeur observée après livraison            | Livrons-nous ce qui compte ?                    |

Ne jamais optimiser le nombre de tests, de boucles ou de documents (loi de Goodhart,
`control-preuves.md` §6). Ne jamais utiliser une métrique pour sanctionner.

## 7. Definition of Done compatible PICCIA

Proportionnée au risque, elle peut exiger : critères satisfaits ; contrôles réellement exécutés et
résultats connus ; non-régression adaptée ; aucun changement de périmètre non validé ; compromis et
limites documentés ; décision architecturale enregistrée si nécessaire ; signaux d'observation
définis ; `audit_piccia.py` vert. Tous les éléments ne sont pas requis pour chaque tâche.
Gabarit : `assets/CLOSE.checklist.md`.

## 8. Limites du cadre

PICCIA ne fournit ni architecture, ni méthode de priorisation complète, ni preuve automatique de
valeur. Il ne remplace ni l'expertise du domaine, ni la revue de sécurité, ni la recherche
utilisateur, ni la gouvernance. Des critères peuvent être précis mais mauvais ; des tests nombreux
mais mal orientés. Il devient contre-productif s'il impose des artefacts excessifs, transforme
Control en approbation bureaucratique ou encourage l'optimisation locale.
