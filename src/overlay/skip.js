'use strict';

// Au relâchement : cacher la fenêtre pendant l'appui lui ferait croire que le
// bouton de la souris reste enfoncé, et elle ignorerait les clics suivants.
document.getElementById('skip').addEventListener('click', () => livechat.skip());
