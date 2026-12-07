# Control et preuves

_Control est la fonction qui rend PICCIA honnête. Ce fichier couvre les moments de Control, les
familles d'oracles, la qualité et la hiérarchie des preuves, le contrôle du contrôle, le protocole
de mesure et l'usage prudent des métriques. Règles K1–K12, G5, G6, G9, G13 ; vérifications `EV*`,
`MC*`, `LP011`._

## 1. Trois moments, trois questions

| Moment      | Question                                | Exemples de contrôles                                                                                               |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Avant**   | Sommes-nous en état de prouver ?        | Critères complets, données de test prêtes, permissions, baseline rejouée, outil de mesure étalonné                  |
| **Pendant** | Les hypothèses tiennent-elles encore ?  | Revue du diff au fil de l'eau, test ciblé après chaque pas, typage, lint, relecture d'un brouillon, goûter la sauce |
| **Après**   | Le résultat satisfait-il les critères ? | Suite complète, non-régression, E2E, mesure avant/après, revue indépendante, observation                            |

Un journal dont toutes les lignes sont « après » signale un Control final déguisé (`LP011`). Le
contrôle « pendant » est le moins cher : un écart vu au pas suivant coûte une ligne ; vu à la fin, il
coûte une enquête.

## 2. Sept familles d'oracles

L'oracle est ce qui permet de dire « correct » ou « incorrect ». Choisir selon la disponibilité de la
vérité et le coût d'erreur :

| Famille                         | Principe                                                                                                  | Force / angle mort                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Règle écrite**                | L'attendu découle d'une spec, d'un contrat, d'un barème                                                   | Fort si la règle est juste ; ne voit pas une règle fausse            |
| **Calcul indépendant**          | L'attendu est recalculé autrement (à la main, tableur, autre algorithme)                                  | Fort contre les erreurs d'implémentation ; coûteux en volume         |
| **Implémentation de référence** | Comparaison différentielle avec une version de confiance ou un concurrent                                 | Puissant en volume ; hérite des bugs de la référence                 |
| **Propriété / invariant**       | Une relation doit tenir pour toute entrée (somme des parts = total)                                       | Couvre l'espace d'entrées ; ne fixe pas la valeur exacte             |
| **Métamorphique**               | Relation entre deux exécutions (trier deux fois = trier une fois ; doubler les prix double le sous-total) | Utile sans oracle direct ; relation à justifier                      |
| **Expert / humain**             | Jugement selon une grille explicite                                                                       | Seul recours pour l'utilisabilité ; variable entre juges             |
| **Baseline**                    | Le comportement précédent, figé, est l'attendu                                                            | Parfait pour la non-régression ; **fige aussi les bugs** — à marquer |

Les combiner selon le risque : le cas panier utilise règle écrite (exemples), calcul indépendant
(test de propriétés sur 500 paniers qui recalcule chaque champ) et contrat d'interface (E2E).

**Anti-oracle** : « la sortie actuelle », « ce que renvoie la fonction », un snapshot ré-enregistré
après le changement (`EV003`). Une approbation / snapshot test n'est un oracle valable que si une
personne a **relu** le snapshot contre la règle au moment où il a été figé.

## 3. Hiérarchie des preuves

De la plus faible à la plus forte :

1. **Déclaration** — « c'est testé », « ça marche ».
2. **Commande rédigée** — `pytest tests/` écrit, non lancé (`EV002`).
3. **Sortie partielle** — un extrait, sans la fin, sans le code de retour.
4. **Sortie complète d'un run identifié** — run CI n° X, code de retour, nombre de tests.
5. **Run reproductible** — version, données, environnement, graine (`EV004`).
6. **Run reproductible dont le dispositif a été éprouvé** — mutation, injection, revue d'oracle.
7. **Observation réelle** — comportement en usage, signal métier.

Une preuve de niveau 1 à 3 ne justifie jamais le statut « réussi ». Les niveaux 4 et 5 suffisent en
risque faible et moyen ; le niveau 6 est attendu en risque élevé (`MC001`) ; seul le niveau 7 parle de
valeur (`DC003`).

## 4. Contrôler le contrôle

Un dispositif de contrôle est un instrument : il peut être faux, insensible ou biaisé. Techniques,
par coût croissant :

| Technique                          | Question à laquelle elle répond                                    | Piège                                                                   |
| ---------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| **Casser exprès**                  | Ce test échoue-t-il si le comportement disparaît ?                 | Ne casser qu'un endroit facile                                          |
| **Entrées connues**                | L'instrument dit-il juste sur des cas dont on connaît la réponse ? | Cas trop simples                                                        |
| **Mutation ciblée**                | La suite tue-t-elle des fautes réalistes ?                         | **Mutant tué par un crash = non probant** ; exiger un échec d'assertion |
| **Mutation outillée**              | Quel score de mutation sur le code modifié ?                       | Coût ; mutants équivalents à écarter                                    |
| **Injection de faute**             | Le système et ses alertes réagissent-ils à une panne ?             | Injecter en environnement contrôlé                                      |
| **Revue indépendante de l'oracle** | L'attendu est-il juste ?                                           | « Indépendant » = n'a pas vu l'implémentation ni son raisonnement       |
| **Contre-exemple / fuzzing**       | Existe-t-il une entrée qui viole la propriété ?                    | Propriété trop faible                                                   |
| **Validation du banc**             | Le protocole de mesure distingue-t-il un vrai écart du bruit ?     | Mesurer d'abord deux fois la même version                               |

**Leçon réelle** (`examples/panier/`) : un mutant « arrondi vers le bas » remplaçait
`ROUND_HALF_UP` par `ROUND_DOWN` sans l'importer. La suite échouait — par `NameError`. Le mutant
paraissait tué ; il ne prouvait rien sur les assertions d'arrondi. Corrigé, il est tué par quatre
échecs d'assertion. Le script distingue désormais les deux cas.

Une suite qui passe **avant** une correction censée corriger le défaut qu'elle teste ne teste pas ce
défaut. Exiger le rouge avant le vert.

## 5. Protocole de mesure (Improve, performance, toute comparaison chiffrée)

Une amélioration chiffrée n'existe que si l'écart dépasse le bruit (M5). Protocole minimal :

1. **Figer** version, données, machine, charge ; noter ce qui ne peut pas être figé.
2. **Valider le banc** : mesurer deux fois la baseline. L'écart observé entre deux mesures de la
   même chose est le bruit — tout gain inférieur est nul.
3. **Échauffer** (caches, JIT, connexions) et écarter les premières itérations.
4. **Répéter** (au moins 10 à 30 exécutions selon la variance) et rapporter médiane **et**
   dispersion (écart interquartile ou intervalle de confiance), jamais un chiffre unique.
5. **Entrelacer** baseline et candidat (A B A B…) pour neutraliser la dérive de la machine.
6. **Mesurer la cible ET les compromis** (mémoire, latence de queue, coût, lisibilité, équité).
7. **Décider sur le seuil écrit en Plan**, pas sur le chiffre obtenu.

(Georges, Buytaert, Eeckhout, _Statistically Rigorous Java Performance Evaluation_, OOPSLA 2007.)

Hors logiciel, même logique : comparer deux méthodes de révision sur des examens blancs équivalents,
pas sur un seul quiz.

## 6. Métriques et loi de Goodhart

« Quand une mesure devient un objectif, elle cesse d'être une bonne mesure. » Tout vérificateur est
un proxy de l'intention, et l'optimisation contre un proxy en creuse l'écart — c'est vrai pour une
équipe qui vise un taux de couverture comme pour un agent entraîné sur des tests.

- La couverture détecte du code non exercé ; elle ne dit pas qu'il est vérifié.
- Le nombre de tests, de boucles, de documents n'est jamais un objectif (`risque.md` §6).
- Coupler chaque métrique cible à une **métrique garde-fou** qui se dégraderait si l'on trichait
  (vitesse ↔ taux d'erreur ; tests verts ↔ score de mutation ; tickets fermés ↔ tickets rouverts).
- Revoir périodiquement si le contrôle détecte encore quelque chose : un contrôle qui n'échoue
  jamais est soit inutile, soit aveugle.

## 7. Choisir des contrôles complémentaires (K2)

Des contrôles dont les angles morts diffèrent valent mieux que beaucoup de contrôles du même type :

| Famille     | Voit                                 | Ne voit pas                              |
| ----------- | ------------------------------------ | ---------------------------------------- |
| Exemples    | Les cas choisis, précisément         | Les cas non imaginés                     |
| Propriétés  | L'espace d'entrées                   | La valeur exacte attendue                |
| Intégration | Les coutures entre composants        | La logique fine                          |
| E2E         | Le parcours réel, le contrat externe | La cause d'un échec ; les branches rares |
| Revue       | Conception, lisibilité, sécurité     | Ce qui ne se voit qu'en exécution        |
| Observation | La valeur, l'usage réel              | Ce qui n'a pas encore été utilisé        |

## 8. Ce qui se consigne

Pour chaque contrôle exécuté : version, données, conditions, attendu et son oracle, observé,
statut, décision, limites (`referentiel.md` §6). Pour chaque contrôle **non** exécuté : pourquoi,
et ce que cela laisse sans preuve. Une limite écrite est une information ; une limite tue est une
dette qui explose en production.
