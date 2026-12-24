# LiveChat

Quelqu'un poste une vidéo, un gif ou une photo dans un salon Discord : elle se joue sur l'écran de tous ceux qui ont LiveChat ouvert. Chacun règle chez lui le coin de l'écran, la taille et le volume.

## Installer

Télécharge `LiveChat-Setup-x.y.z.exe` depuis la page [Releases](../../releases) et lance-le. L'appli n'est pas signée : si Windows affiche « Windows a protégé votre ordinateur », clique sur « Informations complémentaires » puis « Exécuter quand même ».

Le repo est privé, donc tes amis n'ont pas accès à la page Releases. Envoie-leur le fichier directement.

## Première connexion (une seule personne)

1. Sur le [portail Discord](https://discord.com/developers/applications), clique sur « New Application ».
2. Page « Bot » : active **Message Content Intent** et enregistre. Sans ça, Discord cache les pièces jointes au bot.
3. Toujours page « Bot » : « Reset Token », puis copie la clé.
4. Dans LiveChat, onglet Connexion : colle la clé, clique sur « Ajouter le bot à un serveur », puis choisis le serveur et le salon.
5. Clique sur « Copier le code d'invitation » et envoie-le à tes amis. Ils n'ont qu'à le coller.

**Le code d'invitation contient la clé du bot.** Ne le donne qu'à des gens de confiance. Le bot ne demande que le droit de voir les salons et de lire l'historique ; si la clé fuite, « Reset Token » sur le portail la rend inutilisable (il faudra redonner un code à tout le monde).

## Bon à savoir

- Fermer la fenêtre laisse l'appli tourner. Pour la quitter : clic droit sur l'icône près de l'horloge.
- `Ctrl + Alt + F10` passe le média en cours.
- En pause, les médias reçus sont ignorés, pas gardés pour plus tard.
- Les jeux en plein écran exclusif masquent les autres fenêtres. Mets le jeu en « fenêtré sans bordure ».
- Les liens Twitter / X (vidéos, gifs, photos), YouTube et TikTok sont lus. Les vidéos YouTube et TikTok s'arrêtent au bout de 10 minutes maximum, et celles dont l'auteur interdit la lecture hors du site sont passées.
- Instagram, Twitch, etc. ne sont pas lus. Les liens directs vers un média, si.
- Quand Twitter refuse de donner un tweet, l'appli passe par [FxTwitter](https://github.com/FxEmbed/FxEmbed), un service tiers gratuit.

## Développer

```sh
npm install
npm start           # lancer l'appli
npm test            # tests unitaires
npm run test:e2e    # la vraie appli face à un faux Discord local
node test/e2e/live.js   # de vrais liens, contre les vrais sites
npm run dist        # installeur dans dist/ (sous Windows)
```

| Fichier | Rôle |
| --- | --- |
| `src/main/bot.js` | connexion à Discord |
| `src/main/media.js` | trouve les médias dans un message |
| `src/main/links.js` | liens Twitter, YouTube et TikTok |
| `src/main/queue.js` | file de lecture |
| `src/main/main.js` | fenêtres, icône, actions |
| `src/overlay/` | la vidéo affichée par-dessus l'écran |
| `src/overlay/embeds.js` | dialogue avec les lecteurs YouTube et TikTok |
| `src/settings/` | la fenêtre de réglages |

Pour publier une version : change `version` dans `package.json` et pousse sur `main`. GitHub Actions teste, construit et publie l'installeur.
