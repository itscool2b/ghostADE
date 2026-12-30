//! Why GitHub or Linear had nothing to say, and the sentence for it.

use ghost_protocol::Millis;
use ghost_protocol::pulls::{AskProblem, AskTrouble};

use super::shape::Repository;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Trouble {
    /// GitHub CLI is not on this computer.
    NoProgram,
    /// Nobody is signed in, or the key is refused.
    SignedOut,
    /// It is not there, or this sign-in may not see it.
    NoAccess,
    /// The organization lets GitHub CLI in only after its own sign-on.
    SingleSignOn,
    /// Asked too often; when it may be asked again, where that was said.
    RateLimited(Option<Millis>),
    Offline,
    /// No answer within the time Ghost waits.
    TooSlow,
    Failed,
}

impl Trouble {
    /// Asking about another repository now would end the same way.
    pub(crate) fn everywhere(&self) -> bool {
        matches!(
            self,
            Self::NoProgram | Self::SignedOut | Self::RateLimited(_) | Self::Offline
        )
    }

    fn kind(&self) -> AskTrouble {
        match self {
            Self::NoProgram => AskTrouble::NoProgram,
            Self::SignedOut => AskTrouble::SignedOut,
            Self::NoAccess | Self::SingleSignOn => AskTrouble::NoAccess,
            Self::RateLimited(_) => AskTrouble::RateLimited,
            Self::Offline => AskTrouble::Offline,
            Self::TooSlow | Self::Failed => AskTrouble::Failed,
        }
    }

    fn until(&self) -> Option<Millis> {
        match self {
            Self::RateLimited(until) => *until,
            _ => None,
        }
    }

    /// What to say about it when GitHub was asked, about one repository or in general.
    pub(crate) fn github(&self, about: Option<&Repository>) -> AskProblem {
        let place = about.map_or("your repositories", Repository::name);
        let text = match self {
            Self::NoProgram => {
                "GitHub CLI is not on this computer, and Ghost asks GitHub through it. Install it from cli.github.com, then run gh auth login in a terminal.".into()
            }
            Self::SignedOut => {
                "GitHub CLI is not signed in. Run gh auth login in a terminal, then ask again.".into()
            }
            Self::NoAccess => match about {
                Some(_) => format!(
                    "GitHub does not show {place} to this sign-in. Check the address of its remote, or ask its owner for access."
                ),
                None => "GitHub does not show this to your sign-in.".into(),
            },
            Self::SingleSignOn => match about {
                Some(repository) => format!(
                    "{} wants its own sign-on before GitHub CLI may read {place}. Run gh auth refresh in a terminal and allow it there.",
                    repository.owner()
                ),
                None => "An organization wants its own sign-on before GitHub CLI may read this. Run gh auth refresh in a terminal and allow it there.".into(),
            },
            Self::RateLimited(_) => {
                "GitHub was asked too often from this account and wants a pause.".into()
            }
            Self::Offline => {
                "GitHub could not be reached. Check the connection, then ask again.".into()
            }
            Self::TooSlow => format!(
                "GitHub took too long to answer about {place}. Ghost asks again next time."
            ),
            Self::Failed => format!(
                "GitHub had a fault of its own and did not answer about {place}. Ask again in a moment."
            ),
        };
        AskProblem {
            kind: self.kind(),
            text,
            until: self.until(),
        }
    }

    /// The same when Linear was asked.
    pub(crate) fn linear(&self) -> AskProblem {
        let text = match self {
            Self::NoProgram | Self::SignedOut | Self::SingleSignOn => {
                "Linear no longer accepts this key. Make a new one in Linear and give it to Ghost again."
            }
            Self::NoAccess => "Linear does not show this to your key.",
            Self::RateLimited(_) => "Linear was asked too often with this key and wants a pause.",
            Self::Offline => "Linear could not be reached. Check the connection, then ask again.",
            Self::TooSlow => "Linear took too long to answer. Ghost asks again next time.",
            Self::Failed => {
                "Linear had a fault of its own and did not answer. Ask again in a moment."
            }
        };
        AskProblem {
            kind: self.kind(),
            text: text.into(),
            until: self.until(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_trouble_has_a_sentence_of_its_own() {
        let repository = Repository::parse("owner/repo").unwrap();
        let every = [
            Trouble::NoProgram,
            Trouble::SignedOut,
            Trouble::NoAccess,
            Trouble::SingleSignOn,
            Trouble::RateLimited(Some(5)),
            Trouble::Offline,
            Trouble::TooSlow,
            Trouble::Failed,
        ];
        let mut said = std::collections::HashSet::new();
        for trouble in &every {
            let problem = trouble.github(Some(&repository));
            assert!(problem.text.ends_with('.'), "{}", problem.text);
            assert!(said.insert(problem.text.clone()), "{}", problem.text);
            assert_eq!(
                problem.until,
                matches!(trouble, Trouble::RateLimited(_)).then_some(5)
            );
            assert!(trouble.linear().text.contains("Linear"));
        }
        // One repository's trouble is not the others'.
        assert!(!Trouble::NoAccess.everywhere() && !Trouble::TooSlow.everywhere());
        assert!(Trouble::Offline.everywhere() && Trouble::RateLimited(None).everywhere());
    }
}
