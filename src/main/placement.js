'use strict';

/**
 * Colonne de l'écran réservée à LiveChat, sur toute la hauteur : un long texte
 * peut ainsi s'étendre sans rétrécir le média. La partie vide est transparente
 * et laisse passer les clics ; le contenu est calé dans le coin choisi.
 */
function overlayBounds(area, { corner, size, margin }) {
  const width = Math.min(Math.round((area.width * size) / 100), area.width - 2 * margin);
  const horizontal = corner.split('-')[1];
  return {
    x: horizontal === 'left' ? area.x + margin : area.x + area.width - margin - width,
    y: area.y + margin,
    width,
    height: area.height - 2 * margin,
  };
}

module.exports = { overlayBounds };
