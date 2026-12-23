# Routage des écarts

_Quand Control trouve un écart, la seule décision qui compte est : dans quelle boucle le traiter ?
Ce fichier donne la classification des causes, la table de routage, l'analyse causale
proportionnée, la distinction correction / action corrective et les critères d'arrêt. Règles G4,
K8–K10, C1–C10 ; vérifications `LP001`–`LP004`, `LP009`._

## 1. Six classes de cause

| Classe             | Signature                                                                                  | Boucle                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **Exigence**       | Le produit fait ce qui est écrit, mais ce qui est écrit est faux, ambigu ou contradictoire | **Plan** — réviser la source de vérité, puis replanifier                   |
| **Conception**     | Chaque partie est conforme, l'assemblage ne peut pas satisfaire le critère                 | **Plan** (souvent une ADR)                                                 |
| **Implémentation** | Le produit ne fait pas ce qui est écrit                                                    | **Correct** du produit                                                     |
| **Test / oracle**  | Le contrôle est faux, insensible ou fragile                                                | **Correct du dispositif** — sans affaiblir l'exigence                      |
| **Mesure**         | Le protocole, la métrique ou les données de mesure sont biaisés                            | **Correct du protocole**, puis nouvelle mesure                             |
| **Environnement**  | Outil, permission, dépendance, infrastructure                                              | Limite de preuve ou correction d'environnement — **pas** un défaut produit |

Classer **avant** de modifier quoi que ce soit (`LP001`). Une cause mal classée produit le pire
résultat possible : un correctif local qui compense une exigence fausse (le code devient la seule
trace d'une règle que personne n'a décidée), ou un test assoupli qui masque un vrai défaut.

## 2. Table de routage complète

| Signal issu de Control                            | Destination                                                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Ambiguïté, contradiction, exigence fausse         | Plan                                                                                               |
| Hypothèse cachée découverte pendant Implement     | Plan (court) : l'écrire, décider, puis reprendre                                                   |
| Défaut local d'implémentation                     | Correct → Control                                                                                  |
| Défaut de conception                              | Plan → ADR si structurant → Implement → Control                                                    |
| Test qui passe alors qu'il ne devrait pas         | Correct du dispositif → méta-contrôle → Control                                                    |
| Test qui échoue alors que le produit est conforme | Correct du dispositif (sans toucher l'exigence) → Control                                          |
| Test instable (flaky)                             | Correct du dispositif : supprimer la cause du non-déterminisme ; **jamais** de relance automatique |
| Protocole de mesure biaisé                        | Correct du protocole → nouvelle mesure                                                             |
| Régression après Improve                          | Correct, ou restauration de la baseline → Control                                                  |
| Optimisation rentable, même besoin                | Improve → Control                                                                                  |
| Nouveau besoin, extension                         | Add → accord → Plan                                                                                |
| Contrôle impossible (outil, permission, accès)    | Statut « non exécutable » + limite de preuve ; arbitrage si la preuve est essentielle              |
| Incident en production                            | Correct (rétablir) ; cause structurelle → Plan / ADR                                               |
| Signal d'observation défavorable                  | Selon la cause : Correct, Improve, Plan ou Stop                                                    |
| Risque résiduel acceptable, rien à ajouter        | Deliver / Observe                                                                                  |
| Coût supérieur à la valeur                        | Stop, ou Plan pour redéfinir                                                                       |

## 3. Correction et action corrective

La distinction vient d'ISO 9001:2015 §10.2 et se transpose directement :

- **Correction** — supprimer l'écart constaté (le centime perdu sur ce partage-ci).
- **Action corrective** — supprimer la **cause** pour empêcher la récurrence (la règle de
  répartition des restes), puis **vérifier l'efficacité** (la famille de défauts ne réapparaît pas).

| Risque de l'écart | Attendu                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Faible            | Correction + test de régression ciblé                                                                           |
| Moyen             | Correction + action corrective + recherche des défauts de la même famille (K10)                                 |
| Élevé             | Les deux + vérification d'efficacité différée (sur des données ou une période ultérieures) + revue indépendante |

Une correction sans action corrective sur un défaut récurrent est un abonnement au même ticket.

## 4. Analyse causale proportionnée

**5 pourquoi** — rapide, suffisant en risque faible ou moyen. S'arrêter quand la réponse désigne
une cause sur laquelle on peut agir et qui, supprimée, empêche la récurrence. Piège : s'arrêter à
« erreur humaine » — demander alors pourquoi le système a permis l'erreur.

**Ishikawa à six branches PICCIA** — quand plusieurs causes se combinent, utiliser les six classes
du §1 comme arêtes (exigence, conception, implémentation, test, mesure, environnement) plutôt que
les « 6 M » génériques : chaque branche pointe directement vers une boucle.

**Question systématique** après toute correction : _quel contrôle existant aurait dû détecter cet
écart, et pourquoi ne l'a-t-il pas fait ?_ La réponse est souvent un Correct du dispositif à faire en
plus du Correct du produit.

## 5. La procédure Correct, détaillée

1. **Reproduire** au plus bas niveau capable d'exprimer l'écart (test unitaire plutôt qu'E2E si
   possible) ; constater l'échec avec le symptôme rapporté (`LP003`).
2. **Classer** la cause (§1) ; si exigence ou conception → Plan (`LP002`).
3. **Écrire le critère de clôture** (« la remise de 10 % sur 1 065 c vaut 107 c »).
4. **Plus petite modification causale** ; revue du diff : rien hors périmètre.
5. **Contrôle de régression** qui échouerait si le défaut revenait (`LP004`) — vérifier qu'il
   échoue sur l'ancienne version.
6. **Recontrôler** la correction **et** le voisinage (même module, même famille) (`LP009`).
7. **Clore** seulement si l'écart a disparu et qu'aucun écart connexe bloquant ne subsiste.

## 6. Critères d'arrêt des boucles

| Boucle  | S'arrêter quand                                                                                                                     |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Correct | Critère de clôture atteint ; **ou** deux tentatives échouées → reclasser la cause (souvent Plan) ; **ou** budget épuisé → arbitrage |
| Improve | Seuil atteint ; **ou** gain < bruit ; **ou** gain marginal décroissant sous le seuil d'arrêt ; **ou** coût / risque > bénéfice      |
| Add     | Valeur non confirmée par le signal attendu dans le délai fixé ; complexité > valeur                                                 |
| Plan    | Ambiguïtés essentielles levées **ou** explicitement reportées avec un propriétaire                                                  |
| Global  | Aucune itération justifiée → Deliver / Observe ou Stop / Maintain                                                                   |

« Deux corrections ratées » est une règle empirique forte, y compris pour un agent : l'échec répété
signale presque toujours une cause mal classée ou un contexte encombré de tentatives — repartir d'un
contexte propre avec ce qui a été appris.

## 7. Stop et Maintain sont des décisions

Arrêter n'est pas abandonner : c'est constater que la prochaine itération coûte plus qu'elle ne
rapporte, preuves à l'appui. Maintenir, c'est garder le niveau atteint avec des contrôles de
non-régression et des signaux d'observation, sans nouvel investissement. Les deux s'écrivent dans
la section Décision, avec ce qui ferait rouvrir le dossier.
