SPEC = smartmet-layer-editor
BUNDLE = build/rpm
SRC = build/src/$(SPEC)

.PHONY: all build bundle rpm test test-installed clean

all: bundle

# tsc for core and server, vite for the UI
build:
	npm run build

# The installed layout: one ESM file with the server and its dependencies, the UI and the
# smartmetd templates beside it (packaging/bundle.mjs)
bundle: build
	rm -rf $(BUNDLE)
	node packaging/bundle.mjs
	cp -r packages/ui/dist $(BUNDLE)/ui
	cp -r packages/server/smartmetd $(BUNDLE)/smartmetd

# The source tarball holds the working tree files git knows of (without docs) and an npm cache of package-lock.json,
# so that %build installs the dependencies without network (npm ci --offline). The cache must be
# made on linux-x64 like the builders: rolldown's native binding is platform specific.
rpm: clean $(SPEC).spec
	mkdir -p $(SRC)
	git ls-files -z --cached --others --exclude-standard -- . ':!docs' | xargs -0 cp --parents -t $(SRC)
	cd $(SRC) && npm ci --cache "$$PWD/npm-cache" --ignore-scripts --no-audit --no-fund && rm -rf node_modules packages/*/node_modules
	tar -C build/src -czf $(SPEC).tar.gz $(SPEC)
	rpmbuild -tb $(SPEC).tar.gz
	rm -f $(SPEC).tar.gz

# The typecheck and the unit tests of the sources, then the installed RPM if there is one
# (CI installs it before make test; a development machine usually has none)
test:
	test -d node_modules || npm ci --no-audit --no-fund
	npm run -s typecheck
	npm test
	if [ -x /usr/bin/smartmet-layer-editor ]; then $(MAKE) test-installed; else echo "smartmet-layer-editor is not installed: skipping test-installed"; fi

# Both installed commands start on a minimal checkout, serve the UI and answer the API
test-installed:
	packaging/test-installed.sh

clean:
	rm -rf build $(SPEC).tar.gz
