<div align="center">

<img src="src/assets/icon.png" alt="" width="88">

# LiveChat

**Les vidéos, gifs et photos de votre salon Discord, directement sur l'écran de tout le monde.**

[Télécharger pour Windows](https://github.com/nleyet/livechat/releases/latest)

## Avertissement

Ce projet est ENTIÈREMENT vibecodé, je l'ai rendu open-source dans le cas où quelqu'un souhaiterait s'en servir pour s'amuser ou comme base sans avoir à dépenser 20€ dans un abonnement Claude

</div>

![Une vidéo partagée depuis Twitter s'affiche dans un coin de l'écran](docs/ecran.png)

Quelqu'un poste une vidéo dans le salon : elle se joue dans un coin de l'écran de tous ceux qui ont LiveChat ouvert, par-dessus le bureau ou un jeu. Chacun choisit chez lui le coin, la taille et le volume. L'idée vient du LiveChat de la Cacabox, mais sans OBS.

## Ce qui s'affiche

- Les vidéos, gifs et photos envoyés dans le salon, et les liens directs vers un média.
- Les liens Twitter / X, avec le texte du tweet, et les liens YouTube, TikTok et Instagram.
- Les MP3 et autres sons, avec le nom du fichier à la place de l'image.
- Les messages sans média, si on coche l'option.

Les médias passent un par un, avec une barre de progression et le nombre de médias en attente. Les messages de bots sont toujours ignorés.

## Installer

1. Téléchargez `LiveChat-Setup-x.y.z.exe` depuis la [dernière version](https://github.com/nleyet/livechat/releases/latest) et lancez-le.
2. L'appli n'est pas signée. Si Windows affiche « Windows a protégé votre ordinateur », cliquez sur « Informations complémentaires » puis « Exécuter quand même ».
3. Un ami utilise déjà LiveChat ? Collez son code d'invitation, et c'est fini. Sinon, créez votre bot.

Les mises à jour se téléchargent et s'installent toutes seules, quand rien n'est en cours de lecture. Pour ne pas attendre, il y a un bouton « Rechercher des mises à jour » dans les réglages. Vos réglages sont conservés.

![Les réglages : coin, taille, volume, durée des photos](docs/reglages.png)

## Créer le bot (une seule personne par groupe)

Il n'y a pas de serveur à héberger, mais il faut votre propre bot Discord, gratuit.

1. Sur le [portail Discord](https://discord.com/developers/applications), cliquez sur « New Application ».
2. Page « Bot », activez **Message Content Intent** et enregistrez. Sans ça, Discord cache les pièces jointes au bot.
3. Toujours page « Bot », cliquez sur « Reset Token » et copiez la clé.
4. Dans LiveChat, onglet Connexion, collez la clé, cliquez sur « Ajouter le bot à un serveur », puis choisissez le serveur et le salon.
5. Cliquez sur « Copier le code d'invitation » et envoyez-le à vos amis.

Ceux qui arrivent avec un code ne peuvent ni changer de salon, ni inviter d'autres gens depuis l'appli. Si vous changez de salon, redonnez-leur un code.

> [!WARNING]
> Le code d'invitation contient la clé du bot. Ne le donnez qu'à des gens de confiance, jamais dans un salon public. S'il fuite, « Reset Token » sur le portail le rend inutilisable.

## Bon à savoir

- Fermer la fenêtre laisse l'appli tourner. Pour la quitter : clic droit sur l'icône près de l'horloge.
- Pour passer un média, survolez-le et cliquez sur « Passer », ou faites `Ctrl + Alt + F10`. Partout ailleurs, les clics traversent la vidéo.
- En pause, les médias reçus sont ignorés, pas gardés pour plus tard.
- Un jeu en plein écran exclusif cache la vidéo. Mettez-le en « fenêtré sans bordure ».
- Les vidéos YouTube et TikTok s'arrêtent au bout de 10 minutes. Celles dont l'auteur interdit la lecture hors du site sont passées.
- Les stories Instagram et Twitch ne sont pas pris en charge. Un post Instagram à plusieurs images n'affiche que la première.

## Vie privée

- LiveChat n'a pas de serveur : chaque appli parle directement à Discord. La clé du bot est chiffrée sur votre PC.
- Un lien vers un site inconnu n'est jamais ouvert directement : l'appli passe par la copie que Discord en garde.
- Les liens Twitter, YouTube et TikTok sont chargés depuis ces sites. Quand Twitter refuse de donner un tweet, l'appli le demande à [FxTwitter](https://github.com/FxEmbed/FxEmbed), un service tiers. Les vidéos TikTok viennent de [fxTikTok](https://github.com/okdargy/fxTikTok) et, s'il ne répond pas, du lecteur officiel. Les liens Instagram passent par OGInstagram : si ce service s'arrête, ils ne marcheront plus.

## Développer

Il faut [Node.js 22](https://nodejs.org) ou plus récent.

```sh
git clone https://github.com/nleyet/livechat.git
cd livechat
npm install
npm start               # lancer l'appli
npm test                # tests unitaires
npm run test:e2e        # la vraie appli face à un faux Discord local
node test/e2e/live.js   # de vrais liens, contre les vrais sites
npm run dist            # installeur dans dist/ (sous Windows)
```

| Fichier | Rôle |
|---|---|
| `src/main/main.js` | Fenêtres, icône, actions |
| `src/main/bot.js` | Connexion à Discord |
| `src/main/media.js` | Trouve les médias dans un message |
| `src/main/links.js` | Liens Twitter, YouTube, TikTok et Instagram |
| `src/main/queue.js` | File de lecture |
| `src/main/updater.js` | Mises à jour |
| `src/overlay/` | Ce qui s'affiche par-dessus l'écran |
| `src/settings/` | Fenêtre de réglages |

**Publier une version** : changez `version` dans `package.json` et poussez sur `main`. GitHub Actions teste, construit et publie l'installeur, puis les applis installées se mettent à jour. Dans un fork, changez aussi `build.publish` dans `package.json`.

## Licence

[AGPL-3.0](LICENSE). Vous pouvez réutiliser et modifier le code, à condition de publier vos modifications sous la même licence.

LiveChat n'est affilié ni à Discord, ni à X, YouTube, TikTok ou Instagram, ni à la Cacabox.
