SPEC = smartmet-layer-editor
BUNDLE = build/rpm
SRC = build/src/$(SPEC)

.PHONY: all build bundle rpm clean

all: bundle

# tsc for core and server, vite for the UI
build:
	npm run build

# The installed layout: one ESM file with the server and its dependencies, the UI and the
# smartmetd templates beside it (packaging/rolldown.config.mjs)
bundle: build
	rm -rf $(BUNDLE)
	npx rolldown -c packaging/rolldown.config.mjs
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

clean:
	rm -rf build $(SPEC).tar.gz
