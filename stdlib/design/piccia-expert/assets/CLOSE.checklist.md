# Checklist de clôture PICCIA (Definition of Done)

_Proportionnée au risque : en mode léger, les cinq premières lignes suffisent._

- [ ] Objectif, périmètre et critères étaient explicites **avant** la réalisation
- [ ] Chaque critère essentiel a un contrôle et un oracle qui ne vient pas du résultat
- [ ] Chaque statut « réussi » cite une preuve réellement exécutée ; le reste est « prévu », « non exécutable » ou « non vérifié »
- [ ] Limites et comportements non vérifiés sont écrits
- [ ] La décision est explicite : livrer · observer · maintenir · arrêter · replanifier
- [ ] Control a été exercé avant, pendant et après les étapes pertinentes
- [ ] Les écarts ont été classés et routés vers la bonne boucle
- [ ] Correct, Improve et Add sont identifiables et chacun a été recontrôlé
- [ ] Aucun test ni critère n'a été modifié pour obtenir du vert (ou la modification est justifiée comme Correct du dispositif)
- [ ] Non-régression adaptée exécutée (risque ≥ moyen)
- [ ] Contrôle du contrôle réalisé (risque élevé) : mutation, faute injectée, oracle revu
- [ ] Compromis, y compris défavorables, documentés
- [ ] Risques acceptés nommés, avec leur arbitre
- [ ] Décision architecturale consignée si structurante
- [ ] Signaux d'observation définis : signal, seuil, propriétaire
- [ ] `python scripts/audit_piccia.py <dossier>` sort 0, ou ses constatations sont expliquées
