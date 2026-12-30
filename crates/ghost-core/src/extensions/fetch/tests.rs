use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;

use ghost_process::{EnvResolver, EnvSource, LeftoverRegistry, ResolvedEnv, process_env};

use super::*;

const FILE: &str = r#"{"id":"tell","name":"Tell","version":"1.0.0","description":"Tells.","author":"Ada","events":[{"on":"chat_finished","run":["node","main.mjs"]}]}"#;

/// A repository on this computer that stands for one on GitHub.
struct Server {
    _home: tempfile::TempDir,
    work: PathBuf,
    scratch: PathBuf,
    git: Git,
}

async fn server() -> Server {
    let home = tempfile::tempdir().expect("tempdir");
    let work = home.path().join("server");
    let scratch = home.path().join("scratch");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::create_dir_all(&scratch).unwrap();
    let env = EnvResolver::fixed(ResolvedEnv {
        vars: process_env(),
        source: EnvSource::Fallback {
            reason: "an extension's repository".into(),
        },
        warnings: vec![],
        resolved_at_ms: 0,
    });
    let git = Git::new(
        &env,
        LeftoverRegistry::disabled(),
        home.path().join("no hooks"),
    )
    .await
    .expect("git");
    let server = Server {
        _home: home,
        work,
        scratch,
        git,
    };
    server.git(&["init", "--quiet", "-b", "main"]);
    // As GitHub answers: files only when asked for, and any object by its name.
    server.git(&["config", "uploadpack.allowFilter", "true"]);
    server.git(&["config", "uploadpack.allowAnySHA1InWant", "true"]);
    server.git(&["config", "core.autocrlf", "false"]);
    server
}

impl Server {
    fn git(&self, arguments: &[&str]) -> String {
        self.git_with(arguments, None)
    }

    fn git_with(&self, arguments: &[&str], input: Option<&[u8]>) -> String {
        use std::io::Write;
        use std::process::Stdio;
        let mut child = Command::new("git")
            .args(["-c", "user.name=Fixture", "-c", "user.email=f@localhost"])
            .args(["-c", "commit.gpgSign=false", "-c", "core.symlinks=false"])
            .args(arguments)
            .current_dir(&self.work)
            .env("GIT_CEILING_DIRECTORIES", self.work.parent().unwrap())
            .stdin(match input {
                Some(_) => Stdio::piped(),
                None => Stdio::null(),
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("git");
        if let Some(input) = input {
            child.stdin.take().unwrap().write_all(input).unwrap();
        }
        let output = child.wait_with_output().expect("git");
        assert!(
            output.status.success(),
            "git {arguments:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    /// Commits these files on top of what is there; returns the commit.
    fn commit(&self, files: &[(&str, &str)]) -> String {
        for (path, text) in files {
            let path = self.work.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        self.git(&["add", "--all"]);
        self.git(&["commit", "--quiet", "-m", "more"]);
        self.git(&["rev-parse", "HEAD"])
    }

    /// Commits what is there and one entry more, whose name no work tree here could hold.
    fn commit_raw(&self, mode: &str, kind: &str, object: &str, path: &str) {
        let mut tree = self.git(&["ls-tree", "-z", "HEAD"]);
        if !tree.ends_with('\0') {
            tree.push('\0');
        }
        tree.push_str(&format!("{mode} {kind} {object}\t{path}\0"));
        let tree = self.git_with(&["mktree", "-z", "--missing"], Some(tree.as_bytes()));
        let commit = self.git(&["commit-tree", "-p", "HEAD", "-m", "raw", &tree]);
        self.git(&["update-ref", "refs/heads/main", &commit]);
    }

    fn wanted(&self, place: Place) -> Wanted {
        let path = self.work.display().to_string().replace('\\', "/");
        Wanted {
            url: format!("file:///{}", path.trim_start_matches('/')),
            place,
            protocols: "file",
        }
    }

    async fn fetch(&self, place: Place) -> Result<Fetched, String> {
        let fetched = fetch(&self.git, &self.scratch, &self.wanted(place)).await;
        assert_eq!(
            std::fs::read_dir(&self.scratch).unwrap().count(),
            0,
            "what was fetched does not stay"
        );
        fetched
    }
}

fn whole() -> Place {
    Place::Known {
        reference: None,
        folder: String::new(),
    }
}

fn named(parts: &[&str]) -> Place {
    Place::Named(parts.iter().map(|part| (*part).to_owned()).collect())
}

#[tokio::test]
async fn one_folder_of_one_commit_is_fetched_and_nothing_stays() {
    let server = server().await;
    let first = server.commit(&[
        ("README.md", "a large repository"),
        ("examples/tell/ghost-extension.json", FILE),
        ("examples/tell/main.mjs", "one"),
        ("examples/tell/lib/more.mjs", "more"),
        ("examples/tell/empty", ""),
    ]);
    server.git(&["tag", "v1"]);
    server.git(&["branch", "feature/new-ones"]);
    let fetched = server
        .fetch(Place::Known {
            reference: None,
            folder: "examples/tell".into(),
        })
        .await
        .expect("fetched");
    assert_eq!(fetched.commit, first);
    assert_eq!(fetched.reference, None);
    assert_eq!(
        fetched.package.paths(),
        ["empty", "ghost-extension.json", "lib/more.mjs", "main.mjs"]
    );
    assert_eq!(fetched.package.manifest().expect("reads").id, "tell");

    // Another commit that changes nothing here has the same tree, one that does has not.
    server.commit(&[("README.md", "changed")]);
    let same = server
        .fetch(named(&["main", "examples", "tell"]))
        .await
        .expect("fetched");
    assert_ne!(same.commit, first);
    assert_eq!(same.tree, fetched.tree);
    assert_eq!(same.reference.as_deref(), Some("main"));
    assert_eq!(same.folder, "examples/tell");
    server.commit(&[("examples/tell/main.mjs", "two")]);
    let newer = server
        .fetch(named(&["main", "examples", "tell"]))
        .await
        .expect("fetched");
    assert_ne!(newer.tree, fetched.tree);

    // A tag, a branch with a slash in its name, and one commit.
    for (place, reference) in [
        (named(&["v1", "examples", "tell"]), "v1"),
        (
            named(&["feature", "new-ones", "examples", "tell"]),
            "feature/new-ones",
        ),
        (named(&[&first, "examples", "tell"]), &first),
    ] {
        let old = server.fetch(place).await.expect(reference);
        assert_eq!(old.commit, first, "{reference}");
        assert_eq!(old.tree, fetched.tree, "{reference}");
        assert_eq!(old.reference.as_deref(), Some(reference));
        assert_eq!(old.folder, "examples/tell");
        assert_eq!(old.package, fetched.package);
    }
}

/// The question for an update: nothing is fetched of what is installed, whatever commit it is at now.
#[tokio::test]
async fn only_what_is_newer_is_fetched_again() {
    let server = server().await;
    let first = server.commit(&[
        ("README.md", "one"),
        ("tell/ghost-extension.json", FILE),
        ("tell/main.mjs", "one"),
    ]);
    server.git(&["tag", "-a", "-m", "the first", "v1"]);
    let at = |reference: Option<&str>| Place::Known {
        reference: reference.map(str::to_owned),
        folder: "tell".into(),
    };
    let now = server.fetch(at(None)).await.expect("fetched");
    assert_eq!(now.commit, first);
    let installed = Installed {
        commit: &now.commit,
        tree: &now.tree,
    };
    let newer = async |reference: Option<&str>| {
        newer(
            &server.git,
            &server.scratch,
            &server.wanted(at(reference)),
            installed,
        )
        .await
        .expect("an answer")
    };
    for reference in [None, Some("main"), Some("v1")] {
        assert_eq!(newer(reference).await, None, "{reference:?}");
    }
    server.commit(&[("README.md", "two")]);
    assert_eq!(newer(None).await, None, "nothing of it changed");
    let second = server.commit(&[("tell/main.mjs", "two")]);
    let found = newer(None).await.expect("newer");
    assert_eq!(found.commit, second);
    assert_eq!(found, server.fetch(at(None)).await.unwrap());
    assert_eq!(newer(Some("v1")).await, None, "a tag stays where it is");
    assert!(whole_commit(&second) && !whole_commit("main") && !whole_commit(&second[1..]));
}

#[tokio::test]
async fn a_server_that_sends_everything_at_once_works_too() {
    let server = server().await;
    server.git(&["config", "uploadpack.allowFilter", "false"]);
    server.git(&["config", "uploadpack.allowAnySHA1InWant", "false"]);
    server.commit(&[("ghost-extension.json", FILE), ("main.mjs", "one")]);
    let fetched = server.fetch(whole()).await.expect("fetched");
    assert_eq!(
        fetched.package.paths(),
        ["ghost-extension.json", "main.mjs"]
    );
}

#[tokio::test]
async fn what_is_not_there_is_said_plainly() {
    let server = server().await;
    server.commit(&[("README.md", "nothing here")]);
    let error = server.fetch(whole()).await.expect_err("no file");
    assert!(error.contains("no ghost-extension.json"), "{error}");

    server.commit(&[("examples/tell/ghost-extension.json", FILE)]);
    let error = server.fetch(whole()).await.expect_err("in a folder");
    assert!(error.contains("one in examples/tell"), "{error}");
    server.commit(&[("examples/copy/ghost-extension.json", FILE)]);
    let error = server.fetch(whole()).await.expect_err("in two folders");
    assert!(error.contains("examples/copy and examples/tell"), "{error}");

    let error = server
        .fetch(named(&["main", "examples", "gone"]))
        .await
        .expect_err("no such folder");
    assert!(error.contains("no folder examples/gone"), "{error}");
    let error = server
        .fetch(named(&["nowhere", "examples"]))
        .await
        .expect_err("no such branch");
    assert!(error.contains("no branch or tag"), "{error}");
    let error = server
        .fetch(named(&["main", "README.md"]))
        .await
        .expect_err("a file");
    assert!(error.contains("no folder"), "{error}");

    let mut elsewhere = server.wanted(whole());
    elsewhere.url.push_str("-gone");
    let error = fetch(&server.git, &server.scratch, &elsewhere)
        .await
        .expect_err("no repository");
    assert!(error.contains("could not find this repository"), "{error}");
}

/// Repositories somebody made to make Ghost write elsewhere, follow a link or run something.
#[tokio::test]
async fn hostile_repositories_are_refused_and_run_nothing() {
    for (mode, path, reason) in [
        ("120000", "main.mjs", "is a link"),
        ("100644", "nul.txt", "every system"),
        ("100644", "a:b", "every system"),
        ("100644", "bad\u{202e}name", "every system"),
        ("100644", "GHOST-extension.json", "upper and lower case"),
    ] {
        let server = server().await;
        server.commit(&[("ghost-extension.json", FILE)]);
        let object = server.git_with(
            &["hash-object", "-w", "--stdin"],
            Some(b"../../outside".as_slice()),
        );
        server.commit_raw(mode, "blob", &object, path);
        let error = server.fetch(whole()).await.expect_err(path);
        assert!(error.contains(reason), "{path}: {error}");
    }

    // Another repository linked in.
    let linked = server().await;
    let commit = linked.commit(&[("ghost-extension.json", FILE)]);
    linked.commit_raw("160000", "commit", &commit, "vendor");
    let error = linked.fetch(whole()).await.expect_err("a submodule");
    assert!(error.contains("vendor is a link"), "{error}");
}

#[tokio::test]
async fn only_the_transports_that_were_allowed_are_used() {
    let server = server().await;
    server.commit(&[("ghost-extension.json", FILE)]);
    let marker = server.scratch.parent().unwrap().join("ran");
    for url in [
        server.wanted(whole()).url,
        format!("ext::sh -c touch% {}", marker.display()),
    ] {
        let wanted = Wanted {
            url,
            place: whole(),
            protocols: "https:ssh",
        };
        fetch(&server.git, &server.scratch, &wanted)
            .await
            .expect_err("not a transport for extensions");
    }
    assert!(!marker.exists(), "an address started a program");
}

#[test]
fn addresses_of_github_are_read_however_they_are_pasted() {
    for (text, repository, ssh, after) in [
        ("owner/repo", "owner/repo", false, vec![]),
        ("https://github.com/owner/repo", "owner/repo", false, vec![]),
        (
            " https://github.com/owner/repo/ ",
            "owner/repo",
            false,
            vec![],
        ),
        (
            "HTTPS://GitHub.com/Owner/Repo.git",
            "Owner/Repo",
            false,
            vec![],
        ),
        ("github.com/owner/re.po", "owner/re.po", false, vec![]),
        ("www.github.com/owner/repo", "owner/repo", false, vec![]),
        (
            "https://github.com/owner/repo?tab=readme-ov-file#usage",
            "owner/repo",
            false,
            vec![],
        ),
        ("git@github.com:owner/repo.git", "owner/repo", true, vec![]),
        (
            "ssh://git@github.com/owner/repo.git",
            "owner/repo",
            true,
            vec![],
        ),
        (
            "https://github.com/owner/repo/tree/main/examples/my%20tool",
            "owner/repo",
            false,
            vec!["main", "examples", "my tool"],
        ),
        ("owner/repo/tree/v1.2", "owner/repo", false, vec!["v1.2"]),
        (
            "https://github.com/owner/repo/blob/main/tell/ghost-extension.json",
            "owner/repo",
            false,
            vec!["main", "tell"],
        ),
    ] {
        let address = Address::read(text).unwrap_or_else(|error| panic!("{text}: {error}"));
        assert_eq!(address.repository, repository, "{text}");
        assert_eq!(address.ssh, ssh, "{text}");
        assert_eq!(address.after, after, "{text}");
        assert!(
            address.url().starts_with(match ssh {
                true => "ssh://git@github.com/",
                false => "https://github.com/",
            }),
            "{}",
            address.url()
        );
    }
}

#[test]
fn every_other_address_is_refused_with_its_reason() {
    for (text, reason) in [
        ("", "Paste"),
        ("repo", "not the address"),
        ("owner/", "not the address"),
        ("-owner/repo", "not the address"),
        ("owner/-repo", "not the address"),
        ("owner/..", "not the address"),
        ("own er/repo", "not the address"),
        ("ow_ner/repo", "not the address"),
        ("https://github.com/owner", "not the address"),
        ("http://github.com/owner/repo", "https://"),
        ("git://github.com/owner/repo", "https://"),
        ("file:///srv/repo", "https://"),
        ("ext::sh", "https://"),
        ("https://gitlab.com/owner/repo", "from GitHub"),
        ("https://github.com.evil.example/o/r", "from GitHub"),
        ("https://github.com@evil.example/o/r", "from GitHub"),
        ("https://token@github.com/o/r", "from GitHub"),
        ("git@evil.example:o/r", "from GitHub"),
        ("C:\\code\\tell", "from GitHub"),
        ("--upload-pack=calc/x", "not the address"),
        ("https://github.com/o/r/pull/4", "page inside"),
        ("https://github.com/o/r/tree/", "not the address"),
        ("https://github.com/o/r/tree/main/../x", "cannot read"),
        ("https://github.com/o/r/tree/main/%2e%2e/x", "cannot read"),
        ("https://github.com/o/r/tree/main/a%2fb", "cannot read"),
        ("https://github.com/o/r/tree/main/a%00b", "cannot read"),
        ("https://github.com/o/r/tree/-main", "cannot read"),
        ("https://github.com/o/r/tree/main:x", "cannot read"),
        ("https://github.com/o/r/tree/a%zz", "cannot read"),
        ("https://github.com/o/r/blob/main/main.mjs", "one file"),
    ] {
        let error = Address::read(text).expect_err(text);
        assert!(error.contains(reason), "{text}: {error}");
    }
}

#[test]
fn a_place_is_shown_as_its_page_at_that_commit() {
    let commit = "a".repeat(40);
    let shown = Origin::Github {
        repository: "owner/repo".into(),
        folder: "my tools/t\u{e9}ll".into(),
        reference: Some("main".into()),
        ssh: false,
        commit: commit.clone(),
        tree: "b".repeat(40),
    }
    .shown();
    assert_eq!(shown.address, "owner/repo/my tools/t\u{e9}ll");
    assert_eq!(
        shown.page.as_deref(),
        Some(format!("https://github.com/owner/repo/tree/{commit}/my%20tools/t%C3%A9ll").as_str())
    );
    let folder = Origin::Folder {
        path: "C:\\code\\tell".into(),
    }
    .shown();
    assert_eq!((folder.page, folder.commit), (None, None));
}

#[test]
fn an_answer_that_does_not_fit_the_question_is_not_read() {
    let id = "1".repeat(40);
    let whole = format!("{id} blob 3\nabc\nrest");
    let (content, rest) = object(whole.as_bytes(), &id).expect("reads");
    assert_eq!((content, rest), (b"abc".as_slice(), b"rest".as_slice()));
    for broken in [
        format!("{} blob 3\nabc\n", "2".repeat(40)),
        format!("{id} missing\n"),
        format!("{id} tree 3\nabc\n"),
        format!("{id} blob 9\nabc\n"),
        format!("{id} blob 18446744073709551615\nabc\n"),
        format!("{id} blob -1\nabc\n"),
        format!("{id} blob 3\nabcd\n"),
        String::new(),
    ] {
        assert!(object(broken.as_bytes(), &id).is_none(), "{broken}");
    }
}

/// Everything here runs on the async runtime the engine has.
#[test]
fn a_fetch_can_be_sent_to_another_thread() {
    fn send<T: Send>(_: T) {}
    let git: Option<Arc<Git>> = None;
    if let Some(git) = git {
        let wanted = Wanted::at(&Address::read("a/b").unwrap());
        send(async move { fetch(&git, Path::new("."), &wanted).await });
    }
}
