%define SPECNAME smartmet-layer-editor
Summary: SmartMet layer editor (Slayer) for WMS and Dali products
Name: %{SPECNAME}
Version: 26.12.5
Release: 1%{?dist}.fmi
License: MIT
Group: SmartMet/Tools
URL: https://github.com/fmidev/smartmet-layer-editor
Source0: %{name}.tar.gz
BuildRoot: %{_tmppath}/%{name}-%{version}-%{release}-root-%(%{__id_u} -n)
BuildArch: noarch

# EL8/EL9: dnf module enable nodejs:22 (EL10 has Node.js 22 by default); EL's nodejs has epoch 1
BuildRequires: nodejs >= 1:22
BuildRequires: /usr/bin/npm
BuildRequires: make
BuildRequires: rpm-build
Requires: nodejs >= 1:22
#TestRequires: nodejs >= 1:22
#TestRequires: /usr/bin/npm
#TestRequires: make
#TestRequires: curl
# ps (a unit test reads the nice value of the started smartmetd)
#TestRequires: procps-ng
# psql reads the region sources of --gis
Recommends: postgresql
# --managed-smartmet starts a SmartMet Server of its own
Recommends: smartmet-server

%description
Slayer edits the WMS and Dali products of a SmartMet Server configuration checkout in the
browser: layer settings, styles, variants, press pages, with previews rendered by a
SmartMet Server. The server, its libraries and the UI are bundled, so no node_modules is
installed; it runs with the system Node.js.

%prep
%setup -q -n %{SPECNAME}

%build
npm ci --offline --cache ./npm-cache --ignore-scripts --no-audit --no-fund
make bundle

%check
node build/rpm/smartmet-layer-editor.mjs 2>&1 | grep -q 'Usage: smartmet-layer-editor'

%install
rm -rf $RPM_BUILD_ROOT
mkdir -p $RPM_BUILD_ROOT%{_datadir}/%{SPECNAME} $RPM_BUILD_ROOT%{_bindir}
cp -a build/rpm/. $RPM_BUILD_ROOT%{_datadir}/%{SPECNAME}/
# a wrapper, not a #! line: EL's brp-mangle-shebangs would rewrite "#!/usr/bin/env node"
cat > $RPM_BUILD_ROOT%{_bindir}/%{SPECNAME} <<'EOF'
#!/bin/sh
exec /usr/bin/node %{_datadir}/%{SPECNAME}/%{SPECNAME}.mjs "$@"
EOF
# the short name, after the editor's own name in the UI
ln -s %{SPECNAME} $RPM_BUILD_ROOT%{_bindir}/slayer

%clean
rm -rf $RPM_BUILD_ROOT

%files
%defattr(0644,root,root,0755)
%attr(0755,root,root) %{_bindir}/%{SPECNAME}
%{_bindir}/slayer
%{_datadir}/%{SPECNAME}

%changelog
* Sat Dec 05 2026 Mika Heiskanen <mika.heiskanen@fmi.fi> - 26.12.5-1.fmi
- WMS preview Display mode: a Leaflet map with the layer in tiles, time playback, and a background and
  foreground chosen from the server's layers (the OSM basemap and its labels by default)
- layers.json regenerated from the current WMS plugin

* Fri Dec 04 2026 Mika Heiskanen <mika.heiskanen@fmi.fi> - 26.12.4-2.fmi
- The command is also available as slayer

* Fri Dec 04 2026 Mika Heiskanen <mika.heiskanen@fmi.fi> - 26.12.4-1.fmi
- First RPM: the server bundled into one ESM file with the UI beside it, run with the system Node.js 22
