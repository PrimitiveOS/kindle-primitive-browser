//! Name lookup through the Android app.
//!
//! The renderer is a static musl binary. Musl reads `/etc/resolv.conf`, which Android does not provide,
//! so the app's DNS helper answers lookups instead. The app passes that helper's abstract socket name in
//! `KB_ANDROID_DNS`. Each lookup is one request on that socket and uses the app's own UID.

use std::{
    io,
    net::{IpAddr, SocketAddr},
};

/// Whether the app provided a DNS helper for this process.
pub(super) fn enabled() -> bool {
    std::env::var_os("KB_ANDROID_DNS").is_some()
}

/// The addresses of `host:port` from the app's DNS helper.
#[cfg(target_os = "linux")]
pub(super) fn resolve(host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    use std::{
        io::{Read, Write},
        net::IpAddr,
        os::{linux::net::SocketAddrExt, unix::net::UnixStream},
        time::Duration,
    };

    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    if host.is_empty() || host.len() > 253 || !host.is_ascii() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid DNS hostname"));
    }
    let name = std::env::var("KB_ANDROID_DNS").map_err(io::Error::other)?;
    let address = std::os::unix::net::SocketAddr::from_abstract_name(name.as_bytes())?;
    let mut socket = UnixStream::connect_addr(&address)?;
    let timeout = Some(Duration::from_secs(6));
    socket.set_read_timeout(timeout)?;
    socket.set_write_timeout(timeout)?;
    socket.write_all(&(host.len() as u16).to_be_bytes())?;
    socket.write_all(host.as_bytes())?;

    let mut count = [0];
    socket.read_exact(&mut count)?;
    if usize::from(count[0]) > super::MAX_ADDRS {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "too many DNS addresses"));
    }
    let mut addresses = Vec::with_capacity(count[0].into());
    for _ in 0..count[0] {
        let mut size = [0];
        socket.read_exact(&mut size)?;
        let ip = match size[0] {
            4 => {
                let mut bytes = [0; 4];
                socket.read_exact(&mut bytes)?;
                IpAddr::from(bytes)
            }
            16 => {
                let mut bytes = [0; 16];
                socket.read_exact(&mut bytes)?;
                IpAddr::from(bytes)
            }
            _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid DNS address")),
        };
        addresses.push(SocketAddr::new(ip, port));
    }
    Ok(addresses)
}

/// Off Android there is no DNS helper; the system resolver is used instead.
#[cfg(not(target_os = "linux"))]
pub(super) fn resolve(_host: &str, _port: u16) -> io::Result<Vec<SocketAddr>> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "no Android DNS helper on this platform"))
}

fn public_dns_sites() -> std::path::PathBuf {
    super::store::data_dir().join("public-dns-sites.txt")
}

/// Whether the user allowed public DNS for this host.
pub(super) fn public_dns_allowed(host: &str) -> bool {
    std::fs::read_to_string(public_dns_sites())
        .is_ok_and(|sites| sites.lines().any(|site| site.eq_ignore_ascii_case(host)))
}

/// Remember that the user allowed public DNS for this host.
pub(super) fn allow_public_dns(host: &str) -> io::Result<()> {
    use std::io::Write;
    if host.is_empty()
        || host.len() > 253
        || !host.contains('.')
        || !host.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
        || host.parse::<IpAddr>().is_ok()
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid public DNS hostname"));
    }
    if !public_dns_allowed(host) {
        std::fs::create_dir_all(super::store::data_dir())?;
        let mut file = std::fs::OpenOptions::new().append(true).create(true).open(public_dns_sites())?;
        writeln!(file, "{host}")?;
    }
    Ok(())
}

/// The public IPv4 addresses of `host`, from Google's DNS-over-HTTPS service.
pub(super) fn resolve_public(host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    use std::{net::Ipv4Addr, time::Duration};
    // A literal endpoint bootstraps DNS while TLS still verifies its certificate.
    let config = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(6)))
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let mut response = agent
        .get("https://8.8.8.8/resolve")
        .query("name", host)
        .query("type", "A")
        .query("edns_client_subnet", "0.0.0.0/0")
        .call()
        .map_err(io::Error::other)?;
    let answer: serde_json::Value = response
        .body_mut()
        .with_config()
        .limit(16 * 1024)
        .read_json()
        .map_err(io::Error::other)?;
    let addresses: Vec<SocketAddr> = answer["Answer"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|record| record["type"].as_u64() == Some(1))
        .filter_map(|record| record["data"].as_str()?.parse::<Ipv4Addr>().ok())
        .filter(|address| {
            !address.is_loopback()
                && !address.is_unspecified()
                && !address.is_private()
                && !address.is_link_local()
                && !address.is_multicast()
                && !address.is_broadcast()
        })
        .take(super::MAX_ADDRS)
        .map(|address| SocketAddr::from((address, port)))
        .collect();
    if answer["Status"].as_u64() != Some(0) || addresses.is_empty() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "public DNS returned no public IPv4 address"));
    }
    Ok(addresses)
}
