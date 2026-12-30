//! Which files of a project nobody hands to a bot. A bot asks from outside, a thousand times if it
//! likes, and what it reads goes on to somebody else's computer: so this keeps more back than the
//! rule for the person at this one ([`restricted`]).

use std::path::Path;

use super::composer::restricted;

/// Names of files and folders that hold keys and sign-ins.
const NAMES: &[&str] = &[
    "id_dsa",
    "id_ecdsa",
    "id_ecdsa_sk",
    "id_ed25519_sk",
    ".git-credentials",
    ".pgpass",
    ".pypirc",
    ".htpasswd",
    ".dockercfg",
    ".kube",
    "kubeconfig",
    ".vault-token",
    ".s3cfg",
    ".boto",
    "_netrc",
    ".yarnrc.yml",
    ".secrets",
    "secrets.json",
    "secrets.yml",
    "secrets.yaml",
    "secrets.toml",
    "service-account.json",
    "service_account.json",
    "application_default_credentials.json",
];

/// How the names of such files end.
const ENDS: &[&str] = &[
    ".env",
    ".pfx",
    ".pkcs12",
    ".p8",
    ".jks",
    ".keystore",
    ".ppk",
    ".gpg",
    ".pgp",
    ".kdb",
    ".kdbx",
    ".mobileprovision",
    ".provisionprofile",
    ".ovpn",
    ".tfvars",
    ".tfstate",
];

/// Whether `path` is, or is in, a place no bot reads from, by its own names: the same whatever a
/// bot may do, and with its secrets hidden too.
pub fn kept_from_bots(path: &Path) -> bool {
    restricted(path)
        // Its folder holds build files in many projects.
        || path.ends_with(".docker/config.json")
        || path.components().any(|part| {
            let name = part.as_os_str().to_string_lossy().to_ascii_lowercase();
            // Every file of variables, whatever comes after: `.env.local`, `.envrc`, `.env-old`.
            name.starts_with(".env")
                || NAMES.contains(&name.as_str())
                || ENDS.iter().any(|end| name.ends_with(end))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_of_keys_and_variables_are_kept_from_bots() {
        for private in [
            ".env",
            "apps/web/.ENV.local",
            ".envrc",
            "deploy/.env-backup",
            "deploy/production.env",
            "ios/App.p8",
            "android/release.keystore",
            "cert/site.pfx",
            "home/.ssh/config",
            "home/id_ecdsa",
            ".git-credentials",
            "infra/live.tfvars",
            "ops/.kube/config",
            "server.pem",
            "home/.docker/config.json",
        ] {
            assert!(kept_from_bots(Path::new(private)), "{private}");
        }
        for plain in [
            "src/environment.ts",
            "src/env.ts",
            "docs/keys.md",
            "src/secrets.rs",
            "keyboard.keymap",
            "src/credentials_form.tsx",
            ".docker/web.Dockerfile",
        ] {
            assert!(!kept_from_bots(Path::new(plain)), "{plain}");
        }
    }
}
