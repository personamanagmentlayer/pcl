# PICCIA hors logiciel — projets de vie et d'organisation

_La même discipline sans code : un résultat défini, une vérification réelle, une décision. Ce
fichier traduit le vocabulaire, donne six cas types et les pièges propres aux projets personnels.
Le dossier `examples/apprentissage/PICCIA.md` et la fixture `tests/fixtures/clean/demenagement.md`
sont audités par le même harnais que les dossiers logiciels._

## 1. Traduction du vocabulaire

| Terme PICCIA       | Dans un projet de vie                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| Critère vérifiable | Ce qu'on pourra constater à une date : un montant, un score, un état, une liste cochée             |
| Oracle             | Le barème, le devis signé, le budget fixé, l'inventaire, la recette, l'avis d'un tiers compétent   |
| Contrôle           | Une vérification datée : relevé, pesée, examen blanc, inventaire, dégustation, essai               |
| Preuve             | Ce qui reste de la vérification : photo, ticket, tableur, note datée, résultat                     |
| Baseline           | La situation de départ **mesurée** : dépenses du mois dernier, score initial, temps actuel         |
| Régression         | Un acquis perdu : une habitude abandonnée, une compétence oubliée, un poste du budget qui redérape |
| Incrément          | Le plus petit essai utile : un carton pilote, une semaine de budget, une session d'étude           |
| Non-périmètre      | Ce qu'on décide explicitement de ne pas faire maintenant                                           |
| Add                | Un nouvel objectif, une pièce de plus, un service en plus                                          |
| Stop / Maintain    | Atteint, on arrête ; ou on garde le rythme sans en rajouter                                        |

## 2. Le mode léger est la norme

Pour la plupart des projets personnels : **une phrase de critère, une vérification réellement faite,
une limite, une décision**. Le mode complet se justifie quand l'enjeu est élevé (rénovation, achat
immobilier, changement de carrière, organisation d'un mariage) ou quand plusieurs personnes
dépendent du résultat.

## 3. Six cas types

### Budget mensuel

- **Plan** : épargner 300 € / mois pendant 6 mois sans découvert ; dépenses obligatoires listées ;
  non-périmètre : investissements.
- **Implement** : budget initial pour un mois (incrément).
- **Control** : _pendant_ — relevé hebdomadaire prévu / réel ; _après_ — solde le 5 du mois suivant.
- **Correct** : un poste dépasse → en chercher la cause (abonnement oublié ? courses non planifiées ?)
  et corriger la cause, pas seulement le mois.
- **Improve** : automatiser le virement d'épargne (bénéfice : moins d'oublis ; baseline : 2 oublis
  sur 3 mois).
- **Add** : un second objectif d'épargne seulement si le premier tient 3 mois de suite.
- **Observe** : épargne réellement obtenue.

### Apprentissage (langue, examen, instrument)

- **Plan** : niveau visé et date ; critère = score à un examen blanc officiel ; budget temps.
- **Control** : quiz _pendant_, examen blanc _après_ chaque mois ; un oral jugé par un tiers
  (oracle indépendant).
- **Correct** : retravailler la compétence en échec, sans changer d'objectif.
- **Improve** : changer de méthode **une à la fois**, avec baseline (temps de révision, score).
- **Add** : nouveau chapitre ou niveau après validation des prérequis.
- Dossier complet : `examples/apprentissage/PICCIA.md`.

### Déménagement

- **Plan** : date, budget, priorités ; non-périmètre (pas de travaux) ; pré-mortem (« le jour J, ça
  a mal tourné : pourquoi ? » → clés, compteurs, ascenseur, internet).
- **Implement** : réservation, carton pilote étiqueté.
- **Control** : inventaire numéroté (oracle), documents, accès, relevés de compteurs datés (preuves).
- **Correct** : traiter les oublis ; **Improve** : meilleur étiquetage ; **Add** : un service
  supplémentaire seulement s'il est justifié.

### Cuisine, réception

- **Plan** : repas, nombre de convives, contraintes alimentaires connues, temps, budget.
- **Control pendant** : goût, cuisson, assaisonnement — le contrôle continu par excellence.
- **Correct** : ajuster sans refaire tout le repas. **Add** : un accompagnement facultatif, ou
  s'arrêter.

### Recherche d'emploi

- **Plan** : poste visé, critères du poste (salaire minimal, trajet, télétravail), cadence de
  candidatures ; non-périmètre (secteurs exclus).
- **Control** : taux de réponse par type de candidature, retours d'entretien.
- **Correct** : CV refusé systématiquement à l'étape 1 → la cause est probablement le CV, pas le
  volume. **Improve** : une seule variable à la fois (titre, lettre, canal), mesurée sur un nombre
  suffisant de candidatures avant de conclure.

### Rénovation, travaux

- **Risque élevé** : coûts, sécurité, irréversibilité. Mode complet.
- **Oracle** : devis signé, normes, plan, avis d'un professionnel indépendant de l'artisan qui
  réalise (indépendance de l'oracle).
- **Control avant** : autorisations, budget de contingence, planning ; **pendant** : visites de
  chantier datées avec photos ; **après** : réception avec liste des réserves.
- **Add** : toute demande « tant qu'on y est » passe par un nouveau devis (accord explicite, coût).

## 4. Pièges propres aux projets personnels

- **Bureaucratiser sa vie.** Un tableur de 12 colonnes pour un dîner est un anti-motif. Le
  dispositif doit coûter moins que le risque qu'il couvre.
- **L'oracle complaisant.** Se juger soi-même là où un tiers ou un barème existe ; comparer à ce
  qu'on a fait plutôt qu'à ce qu'on visait.
- **La baseline reconstituée.** « Je dépensais à peu près… » : mesurer avant de changer.
- **Add pour se motiver.** Ajouter un objectif quand le premier n'est pas tenu.
- **Ne jamais s'arrêter.** Atteindre l'objectif et en inventer un autre aussitôt ; « Stop » est une
  issue, et « Maintain » aussi.
- **Changer trois choses à la fois.** Nouvelle méthode, nouvel horaire, nouvel outil : on ne saura
  pas ce qui a marché.

## 5. Checklist

`assets/NON-LOGICIEL.checklist.md` — une page, à remplir en cinq minutes.
