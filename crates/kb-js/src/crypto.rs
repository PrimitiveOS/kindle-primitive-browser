//! The native primitives behind the page's Web Crypto API.

use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use rquickjs::{Ctx, Function, Object, TypedArray};
use url::{Host, Url};

const RANDOM_LIMIT: usize = 65_536;

fn secure_context(page: &str) -> bool {
    let Ok(url) = Url::parse(page) else {
        return false;
    };
    match url.scheme() {
        "https" => true,
        "http" => match url.host() {
            Some(Host::Domain(domain)) => domain.trim_end_matches('.') == "localhost",
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            None => false,
        },
        _ => false,
    }
}

pub(super) fn install<'js>(
    ctx: &Ctx<'js>,
    native: &Object<'js>,
    page: &str,
) -> rquickjs::Result<()> {
    native.set("secureContext", secure_context(page))?;
    let rng = SystemRandom::new();
    native.set(
        "cryptoRandom",
        Function::new(ctx.clone(), move |cx: Ctx<'js>, size: usize| {
            if size > RANDOM_LIMIT {
                return Ok(None);
            }
            let mut bytes = vec![0; size];
            if rng.fill(&mut bytes).is_err() {
                return Ok(None);
            }
            TypedArray::new(cx, bytes).map(Some)
        })?,
    )?;
    native.set(
        "cryptoDigest",
        Function::new(
            ctx.clone(),
            |cx: Ctx<'js>, algorithm: String, bytes: TypedArray<u8>| {
                let algorithm = match algorithm.as_str() {
                    "SHA-1" => &digest::SHA1_FOR_LEGACY_USE_ONLY,
                    "SHA-256" => &digest::SHA256,
                    "SHA-384" => &digest::SHA384,
                    "SHA-512" => &digest::SHA512,
                    _ => return Ok(None),
                };
                // The prelude passes its own unshared snapshot and no page code runs here.
                let Some(bytes) = (unsafe { bytes.as_bytes() }) else {
                    return Ok(None);
                };
                let result = digest::digest(algorithm, bytes);
                TypedArray::new(cx, result.as_ref().to_vec()).map(Some)
            },
        )?,
    )
}
