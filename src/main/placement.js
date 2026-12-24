'use strict';

/**
 * Zone de l'écran réservée aux médias. Elle est carrée (dans la limite de la
 * hauteur de l'écran) pour qu'une vidéo verticale reste aussi lisible qu'une
 * vidéo horizontale ; le média est ensuite calé dans le coin choisi.
 */
function overlayBounds(area, { corner, size, margin }) {
  const width = Math.min(Math.round((area.width * size) / 100), area.width - 2 * margin);
  const height = Math.min(width, area.height - 2 * margin);
  const [vertical, horizontal] = corner.split('-');
  return {
    x: horizontal === 'left' ? area.x + margin : area.x + area.width - margin - width,
    y: vertical === 'top' ? area.y + margin : area.y + area.height - margin - height,
    width,
    height,
  };
}

module.exports = { overlayBounds };
