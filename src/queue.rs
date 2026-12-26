//! File de lecture : un seul média à l'écran, les autres attendent leur tour.

use std::collections::VecDeque;

use crate::media::Item;

const MAX_WAITING: usize = 50;
const MAX_SEEN: usize = 500;

#[derive(Default)]
pub struct Queue {
    waiting: VecDeque<Item>,
    seen: VecDeque<String>,
    last_id: u64,
    pub current: Option<Item>,
}

impl Queue {
    pub fn len(&self) -> usize {
        self.waiting.len()
    }

    /// Retient un média reçu ; renvoie `false` s'il l'avait déjà été.
    pub fn remember(&mut self, key: &str) -> bool {
        if self.seen.iter().any(|k| k == key) {
            return false;
        }
        self.seen.push_back(key.to_owned());
        if self.seen.len() > MAX_SEEN {
            self.seen.pop_front();
        }
        true
    }

    /// Vrai si un média (et pas seulement le texte) de ce message a déjà été reçu.
    pub fn has_media_from(&self, message_id: &str) -> bool {
        self.seen.iter().any(|key| {
            key.strip_prefix(message_id).is_some_and(|rest| rest.starts_with(':') && rest != ":t")
        })
    }

    /// Renvoie `true` si le média à l'écran a changé.
    pub fn push(&mut self, items: Vec<Item>) -> bool {
        for mut item in items {
            if self.waiting.len() < MAX_WAITING {
                self.last_id += 1;
                item.id = self.last_id;
                self.waiting.push_back(item);
            }
        }
        if self.current.is_some() || self.waiting.is_empty() {
            return false;
        }
        self.advance();
        true
    }

    pub fn advance(&mut self) {
        self.current = self.waiting.pop_front();
    }

    /// Vrai si `id` est encore à l'écran : une fin de lecture peut arriver en retard.
    pub fn is_current(&self, id: u64) -> bool {
        self.current.as_ref().is_some_and(|item| item.id == id)
    }

    pub fn clear(&mut self) {
        self.waiting.clear();
        self.current = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(text: &str) -> Item {
        Item { text: text.into(), ..Item::default() }
    }

    #[test]
    fn joue_un_media_a_la_fois_dans_l_ordre() {
        let mut queue = Queue::default();
        assert!(queue.push(vec![item("a"), item("b")]));
        assert!(!queue.push(vec![item("c")]));
        assert_eq!((queue.current.as_ref().unwrap().text.as_str(), queue.len()), ("a", 2));
        let old = queue.current.as_ref().unwrap().id;
        queue.advance();
        assert!(!queue.is_current(old));
        assert_eq!(queue.current.as_ref().unwrap().text, "b");
        queue.clear();
        assert!(queue.current.is_none() && queue.len() == 0);
    }

    #[test]
    fn limite_la_file() {
        let mut queue = Queue::default();
        queue.push((0..200).map(|_| item("x")).collect());
        assert_eq!(queue.len(), MAX_WAITING - 1);
    }

    #[test]
    fn reconnait_les_medias_deja_recus() {
        let mut queue = Queue::default();
        assert!(queue.remember("12:t"));
        assert!(!queue.remember("12:t"));
        assert!(!queue.has_media_from("12"));
        queue.remember("12:a:1");
        assert!(queue.has_media_from("12"));
        assert!(!queue.has_media_from("1"));
    }
}
