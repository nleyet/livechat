//! Place de la fenêtre des médias sur l'écran.

use crate::config::Corner;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

/// Colonne de l'écran réservée à LiveChat, sur toute la hauteur : un long texte
/// peut ainsi s'étendre sans rétrécir le média. La partie vide est transparente
/// et laisse passer les clics ; le contenu est calé dans le coin choisi.
pub fn overlay_bounds(area: Rect, corner: Corner, size: f64, margin: f64) -> Rect {
    let width = (area.width * size / 100.0).round().min(area.width - 2.0 * margin);
    Rect {
        x: if corner.is_left() { area.x + margin } else { area.x + area.width - margin - width },
        y: area.y + margin,
        width,
        height: area.height - 2.0 * margin,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn place_la_fenetre_dans_le_coin_choisi() {
        let area = Rect { x: 100.0, y: 0.0, width: 1920.0, height: 1040.0 };
        let right = overlay_bounds(area, Corner::BottomRight, 30.0, 24.0);
        assert_eq!(right, Rect { x: 1420.0, y: 24.0, width: 576.0, height: 992.0 });
        assert_eq!(overlay_bounds(area, Corner::TopLeft, 30.0, 24.0).x, 124.0);
    }

    #[test]
    fn ne_depasse_jamais_de_l_ecran() {
        let area = Rect { x: 0.0, y: 0.0, width: 1000.0, height: 800.0 };
        assert_eq!(overlay_bounds(area, Corner::TopLeft, 80.0, 200.0).width, 600.0);
    }
}
