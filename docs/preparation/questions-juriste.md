# Questions pour un juriste — ListingFlow

État au 9 décembre 2026. **Rien ici n'affirme que les pages sont conformes.** Ce document décrit ce qui est
publié, ce que dit le texte de loi trouvé, et les points à faire confirmer.

## 1. Ce que les pages publiées affichent aujourd'hui

**Mentions légales** (`/mentions-legales`) :
- Éditeur : Farouq Dib, personne physique ; contact farouqdib@gmail.com ; directeur de la publication : Farouq Dib.
- Mention : « Conformément à la LCEN, l'éditeur, personne physique éditant ce service à titre non
  professionnel, ne publie ni son adresse ni son numéro de téléphone ; ses éléments d'identification ont été
  communiqués à l'hébergeur. »
- Hébergeur : Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis (adresse recopiée de la
  politique de confidentialité officielle de Vercel).
- Base de données : Neon (PostgreSQL), région de Francfort, **sans adresse**.

**Conditions** (`/conditions`) : service gratuit, fourni « en l'état » ; l'utilisateur confirme chaque
écriture et reste responsable de ses annonces ; exclusion des dommages indirects, sauf faute lourde ou
intentionnelle et sauf interdiction légale ; services tiers ; droit français ; démarche amiable puis
« tribunaux français compétents ».

**Ce que l'éditeur a vérifié :** son adresse postale figure dans son compte de facturation Vercel.

## 2. Ce que dit le texte trouvé (LCEN, article 1-1, en vigueur depuis le 23 mai 2024)

- **I, 1°** : une personne physique qui édite un service en ligne met à disposition ses nom, prénoms,
  domicile et numéro de téléphone (et son numéro d'inscription au registre, le cas échéant).
- Le texte demande aussi d'indiquer le directeur de la publication et l'identité du prestataire qui stocke
  les données (nom, adresse, téléphone).
- **II** : un éditeur **non professionnel** peut ne rendre public que le nom et l'adresse de son hébergeur, à
  condition de lui avoir **préalablement** communiqué ses éléments d'identification. L'hébergeur est tenu au
  secret professionnel, sauf demande de la justice. Le droit de réponse passe alors par l'hébergeur.

Source : [Légifrance, LCEN article 1-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000049568614)

## 3. Risques et points à confirmer

| # | Risque | Pourquoi c'est incertain |
|---|---|---|
| R1 | ListingFlow n'est peut-être **pas « non professionnel »** | Il est gratuit et édité par un particulier, mais il s'adresse à des vendeurs (souvent professionnels) et fait partie de l'écosystème commercial eBay. Si l'activité est jugée professionnelle, l'anonymat ne s'applique plus : il faudrait publier domicile et téléphone, ou passer par une structure (par exemple une micro-entreprise avec adresse de domiciliation). |
| R2 | **Neon** pourrait aussi compter comme prestataire qui « stocke les données » | Dans ce cas, son nom et son adresse devraient peut-être figurer, alors que la page ne donne pas son adresse. |
| R3 | **Identification auprès de Vercel** incomplète | La facture Vercel porte un nom d'équipe (« farouqdib-3351's projects ») et non ton nom. L'adresse y est, mais le nom l'est-il assez clairement ? |
| R4 | **RGPD** : l'anonymat LCEN ne dispense pas forcément d'identifier le responsable du traitement | L'article 13 du RGPD exige « l'identité et les coordonnées » du responsable : nom et e-mail suffisent-ils ? |
| R5 | **Conditions** et **consommateurs** | Certains utilisateurs pourraient agir comme consommateurs. Une limitation de responsabilité peut alors être jugée abusive. |
| R6 | **Conditions** et **contrat eBay** | Le contrat API eBay semble exiger que les utilisateurs finaux soient liés par des conditions compatibles avec celles d'eBay (eBay « tiers bénéficiaire »). Aucune clause ne le prévoit aujourd'hui. |
| R7 | Le nom « eBay » dans les textes | La phrase « pour vendeurs eBay » est descriptive, mais les règles de marque d'eBay limitent son usage dans les slogans (voir checklist-ebay.md). |
| R8 | Obligations européennes sur les services numériques (DSA) | Probablement sans objet (ListingFlow ne publie aucun contenu au public), mais c'est à confirmer. |

## 4. Questions à poser

1. ListingFlow (gratuit, sans revenu, édité par un particulier, destiné à des vendeurs eBay) relève-t-il de
   l'édition **à titre non professionnel** (LCEN, art. 1-1, II) ? Qu'est-ce qui changerait cette réponse (dons,
   version payante, publicité) ?
2. La mention d'anonymat publiée (citée en section 1) est-elle correctement rédigée ? Faut-il ajouter
   quelque chose, par exemple sur le droit de réponse ?
3. **Neon**, qui stocke la base de données, doit-il figurer avec son nom et son adresse ? Faut-il citer
   Neon Inc. ou Databricks ?
4. En cas d'anonymat LCEN, quelles coordonnées du **responsable du traitement** le RGPD impose-t-il dans la
   politique de confidentialité ?
5. Les informations transmises à Vercel (compte, adresse de facturation) suffisent-elles comme « éléments
   d'identification communiqués à l'hébergeur » ?
6. Quelle **base légale** retenir pour chaque finalité (exécution du service, sécurité et journaux, limites
   d'usage, notifications eBay de suppression) ?
7. Quelles **garanties de transfert hors UE** citer pour Vercel et Neon, et faut-il signer ou accepter
   quelque chose de plus que leurs DPA ?
8. La clause de responsabilité des Conditions est-elle valable face à des vendeurs **consommateurs** ?
   Faut-il distinguer les vendeurs professionnels et non professionnels ?
9. Faut-il ajouter aux Conditions une clause liée au **contrat API eBay** (respect des conditions d'eBay,
   eBay tiers bénéficiaire) ? Avec quelle formulation ?
10. Faut-il une **date de version** et une procédure de modification des Conditions et de la politique de
    confidentialité ?
11. Un **registre des traitements** est-il nécessaire dans ce cas, et une procédure en cas de fuite de
    données ?
12. Le tutoiement dans les pages pose-t-il un problème ?
13. Le DSA impose-t-il une obligation à ListingFlow, par exemple un point de contact ?
