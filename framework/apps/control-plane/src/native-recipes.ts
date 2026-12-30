import type { NativeProfile } from "@client-agent-os/verifier-engine/native";

// Only the host chooses functions, suites and assertions. PRD parameters are
// bounded data literals. No names, expressions or test bodies come from clients.
export type Behavior =
  | { module: "reference/character-tags"; labels: string[]; keep: string[]; collapse?: boolean; restricted?: boolean }
  | { module: "reference/group-tag-labels" }
  | { module: "reference/detail-bio"; codepoints: string[]; restricted?: boolean }
  | { module: "reference/template-literal" };

type Target = Pick<NativeProfile, "source" | "reference" | "required"> & { caller: string };
const sheet = "screens/ExampleProfile/hooks/__tests__/useCharacterDetailSheet.description.test.tsx";
const groupSuite = (name: string) => "screens/ExampleRoom/__tests__/" + name + ".test.tsx";
const targets: Record<Behavior["module"], Target> = {
  "reference/character-tags": {
    source: "services/labels/tagDisplay.ts",
    reference: "services/labels/__tests__/tagDisplay.test.ts",
    required: ["screens/ExampleProfile/utils/__tests__/characterDetailSheetUtils.test.ts"],
    caller: "screens/ExampleSearch/__tests__/PopularRankRow.test.tsx",
  },
  "reference/group-tag-labels": {
    source: "services/room/groupTagLabels.ts",
    reference: "services/room/__tests__/groupTagLabels.test.ts",
    required: [],
    caller: groupSuite("GroupOpeningFilmContent"),
  },
  "reference/detail-bio": {
    source: "services/api/profileClient.ts",
    reference: "services/api/__tests__/profileClient.test.ts",
    required: [],
    caller: sheet,
  },
  "reference/template-literal": {
    source: "utils/characterTemplateVars.ts",
    reference: "utils/__tests__/characterTemplateVars.test.ts",
    required: [],
    caller: sheet,
  },
};

type Group = "public" | "independent" | "caller";
type Probe = { group: Group; suite: string; method: string; kind: "pass" | "assertion"; body: string; async: boolean };
const literal = (value: unknown) =>
  JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

function detail(input: Record<string, string>, expected: string) {
  return `mockDetail=characterDetailFromPreloadedValue(${literal({ slug: "ava", name: "Ann", ...input })})!;
    await act(async()=>{screen=renderer.create(<Harness/>);});
    expect(description).toBe(${literal(expected)});`;
}
// Use the existing requestRaw fixture to exercise the DTO mapping without network access.
function apiDetail(description: string, bio: string, expected: string) {
  const character = { id: "42", slug: "ava", character_name: "Ava", description, bio };
  return `jest.mocked(requestRaw).mockResolvedValueOnce(${literal(JSON.stringify({ data: { character } }))})
     .mockResolvedValue(${literal(JSON.stringify({ data: { items: [] } }))});
    const fetched=await getCharacterDetail("ava");
    expect(fetched.description).toBe(${literal(expected)});
    expect(characterDetailToPreloadRecord(fetched).description).toBe(${literal(expected)});
    expect(fetched.name).toBe("Ava");`;
}
function rank(input: string[], expected: string[]) {
  return `const pressed=jest.fn();
    let root!: ReactTestRenderer;
    act(()=>{root=renderer.create(<PopularRankRow item={{...item,tags:${literal(input)}}} rank={1} onPress={pressed}
      formatTemplateText={formatTemplateText}/>);});
    try {
      const labels=root.root.findByProps({testID:'hot-search-tags'}).findAllByType(Text).map(n=>n.props.children);
      expect(labels).toEqual(${literal(expected)});
      act(()=>root.root.findByType(Pressable).props.onPress());
      expect(pressed).toHaveBeenCalledTimes(1);
    } finally {act(()=>root.unmount());}`;
}

export function compileProbes(behavior: Behavior) {
  const { caller, ...target } = targets[behavior.module];
  const sourceScope: NativeProfile["sourceScope"] =
    behavior.module === "reference/group-tag-labels"
      ? "group-labels"
      : behavior.module === "reference/detail-bio" && behavior.restricted
      ? "detail-description"
      : behavior.module === "reference/character-tags" && (behavior.collapse || behavior.restricted)
      ? "character-labels"
      : undefined;
  const probes: Probe[] = [];
  const add = (
    group: Group,
    name: string,
    kind: Probe["kind"],
    body: string,
    async = group === "caller" && caller === sheet,
    suite = group === "caller" ? caller : target.reference
  ) => {
    probes.push({ group, suite, method: "intake " + group + " " + name, kind, body, async });
  };
  switch (behavior.module) {
    case "reference/group-tag-labels": {
      const labels = (input: string[], expected: string[]) => `const raw=${literal(input)};
        Object.freeze(raw);
        expect(groupTagLabels(raw)).toEqual(${literal(expected)});
        expect(raw).toEqual(${literal(input)});`;
      add(
        "public",
        "normalize before display",
        "assertion",
        labels([" River ", "  ", "Lake", "River"], ["River", "Lake"])
      );
      add("public", "case-sensitive labels", "pass", labels(["River", "river"], ["River", "river"]));
      add(
        "independent",
        "aliases and translated collisions",
        "assertion",
        `await i18n.changeLanguage("de");
        ` +
          labels(
            ["multi-character", "Charaktergruppe", "reverse-harem", "reverseharem", "Nova"],
            ["Charaktergruppe", "Umgekehrter Harem", "Nova"]
          ),
        true
      );
      add(
        "independent",
        "trim before translating",
        "assertion",
        `await i18n.changeLanguage("pt-BR");
        ` + labels(["  multi-character ", " Horizonte  ", "Vários personagens"], ["Vários personagens", "Horizonte"]),
        true
      );
      add(
        "independent",
        "spaces inside are significant",
        "assertion",
        labels(["\u3000", "\tA  B ", "A B", "A  B", "a b", "A B"], ["A  B", "A B", "a b"])
      );
      add(
        "independent",
        "preserve unknown and first spelling",
        "pass",
        labels(
          ["Cloud  Bay", "Cloud Bay", "CLOUD", "Cloud", "NSFW"],
          ["Cloud  Bay", "Cloud Bay", "CLOUD", "Cloud", "NSFW"]
        )
      );
      add("independent", "empty input", "pass", labels([], []));
      // Exercise each actual consumer with its own suite and a fresh load of the production module.
      for (const [kind, input, expected] of [
        ["assertion", [" Pebble ", "", "Light", "Pebble", "light"], ["Pebble", "Light", "light"]],
        ["pass", ["Day", "DAY", "Star  Sky"], ["Day", "DAY", "Star  Sky"]],
      ] as const) {
        const data = literal(input),
          want = literal(expected);
        add(
          "caller",
          "opening " + kind,
          kind,
          `mount(0,[],{...detail,tags:${data}});
          expect(tree.root.findByType(OpeningFilmProfileView).props.tags).toEqual(${want});`
        );
        add(
          "caller",
          "room " + kind,
          kind,
          `const tags=store.getSnapshot().detail.tags;
          const previous=tags.splice(0,tags.length,...${data});
          try {
            mount();
            expect(tree!.root.findByType(ImmersiveDetailView).props.data.tags).toEqual(${want});
            expect(tags).toEqual(${data});
          } finally {tags.splice(0,tags.length,...previous);}`,
          false,
          groupSuite("GroupRoomDetailContent")
        );
        add(
          "caller",
          "notification " + kind,
          kind,
          `await mount();
          await act(async()=>{finish({groupId:'1',slug:'group',detail:{...mockDetail,tags:${data}},canReadCommunity:true,sourceCharacters:{}});});
          expect(tree.root.findByType(ImmersiveDetailView).props.data.tags).toEqual(${want});`,
          true,
          groupSuite("GroupNotificationDetailContent.preload")
        );
      }
      break;
    }
    case "reference/character-tags": {
      const terms = behavior.labels;
      // Fresh sentinels cannot accidentally be hidden by the requested filter.
      const safe = (suffix: string) => {
        let word = "Qa_" + suffix;
        while (terms.some((t) => t.toLowerCase() === word.toLowerCase())) word += "_";
        return word;
      };
      const one = safe("One"),
        two = safe("Two"),
        three = safe("Three"),
        four = safe("Four");
      const check = (input: string[], expected: string[], limit: number) => `const values=Object.freeze(${literal(
        input
      )});
        expect(uniqueCharacterTags(values,${limit})).toEqual(${literal(expected)});
        expect(values).toEqual(${literal(input)});`;
      if (behavior.collapse) {
        add(
          "public",
          "collapse before deduplication",
          "assertion",
          check([" Blue  Bird ", "blue bird", "Wave"], ["Blue Bird", "Wave"], 2)
        );
        add(
          "independent",
          "mixed separators",
          "assertion",
          check([" A\u00a0\tB ", "a\r\nb", "猫\u3000友", " 猫  友 "], ["A B", "猫 友"], 3)
        );
        add(
          "independent",
          "keep punctuation and word boundaries",
          "pass",
          check(["Sci Fi", "SciFi", "Sci-Fi", "Sci.Fi"], ["Sci Fi", "SciFi", "Sci-Fi", "Sci.Fi"], 4)
        );
        add(
          "independent",
          "shared detail and chat use eight slots",
          "assertion",
          `const raw=["SFW","Tall  Tree","tall tree","B","C","D","E","F","G","H","I"];
           const copy=raw.slice();
           expect(uniqueTags(raw)).toEqual(["Tall Tree","B","C","D","E","F","G","H"]);
           expect(raw).toEqual(copy);`
        );
        add(
          "independent",
          "category translation",
          "pass",
          `await i18n.changeLanguage("ja");
          expect(tagDisplayLabel(" FICTIONAL ")).toBe("フィクション");`,
          true
        );
      }
      terms.forEach((label, i) => {
        add("public", "filter " + (i + 1), "assertion", check([one, label, two], [one, two], 3));
        const variant = label.toLowerCase() === label ? label.toUpperCase() : label.toLowerCase();
        add(
          "independent",
          "variant " + (i + 1),
          "assertion",
          check(["  " + variant + "\t", two, two.toLowerCase(), one], [two, one], 2)
        );
        let longer = label + "_" + one;
        while (terms.some((t) => t.toLowerCase() === longer.toLowerCase())) longer += "_";
        add("independent", "exact match " + (i + 1), "pass", check([longer, one], [longer, one], 4));
      });
      behavior.keep.forEach((term, i) =>
        add("independent", "keep requested " + (i + 1), "pass", check(["  " + term + "  "], [term], 1))
      );
      add(
        "public",
        "retain first spelling",
        "pass",
        check(["sfw", one, " ", one.toLowerCase(), two, "NSFW"], [one, two], 4)
      );
      add(
        "independent",
        "retain limits",
        "pass",
        check([three, two, one], [three, two], 2) + "expect(uniqueCharacterTags(values,0)).toEqual([]);"
      );
      add(
        "caller",
        "rank fills visible slots",
        "assertion",
        behavior.collapse
          ? rank(["Day  Sky", "day sky", two, three, four], ["Day Sky", two, three, four])
          : rank([...terms, one, two, three, four], [one, two, three, four])
      );
      add("caller", "rank navigation", "pass", rank([two, two, "SFW", four], [two, four]));
      // Confirm both consumers preserve their own eight-slot limit. Neither
      // consumer can borrow the ranking component's four-slot result.
      const slots = [one, two, three, four, safe("Five"), safe("Six"), safe("Seven"), safe("Eight")];
      for (const kind of ["assertion", "pass"] as const) {
        const changed = kind === "assertion";
        const before =
          changed && behavior.collapse
            ? [one + "  X", one + " X", ...slots.slice(1)]
            : [...(changed ? terms : []), ...slots];
        const after = changed && behavior.collapse ? [one + " X", ...slots.slice(1)] : slots;
        const data = literal([...before, safe("Nine")]),
          want = literal(after);
        add(
          "caller",
          "detail tags " + kind,
          kind,
          `mockDetail=characterDetailFromPreloadedValue({slug:"ava",name:"Ann",tags:${data}})!;
          let seen:string[]=[];
          function TagHarness(){seen=useCharacterDetailSheet({slug:"ava"},()=>{}).tags;return null;}
          await act(async()=>{screen=renderer.create(<TagHarness/>);});
          expect(seen).toEqual(${want});`,
          true,
          sheet
        );
        add(
          "caller",
          "chat tags " + kind,
          kind,
          `persist("ava",{tags:${data}});
          await mount();
          expect(profile.tags).toEqual(${want});`,
          true,
          "screens/ChatRoom/hooks/__tests__/useChatRoomEntryProfile.test.tsx"
        );
      }
      break;
    }
    case "reference/detail-bio": {
      const chars = behavior.codepoints.map((c) => String.fromCodePoint(parseInt(c, 16)));
      const check = (description: string, bio: string, expected: string) =>
        `expect(characterDetailFromPreloadedValue(${literal({
          slug: "ava",
          description,
          bio,
        })})?.description).toBe(${literal(expected)});`;
      chars.forEach((char, i) => {
        add("public", "fallback " + (i + 1), "assertion", check(" " + char, "  River ", "River"));
        add(
          "independent",
          "api fallback " + (i + 1),
          "assertion",
          apiDetail(char + "  ", char + " Read\n{{char}}👩‍🚀" + char, "Read\n{{char}}👩‍🚀"),
          true
        );
        add(
          "independent",
          "edges " + (i + 1),
          "assertion",
          check("\n" + char + "\t" + char, char + "  a" + char + "b👩‍🚀\n" + char, "a" + char + "b👩‍🚀")
        );
        add("independent", "primary " + (i + 1), "assertion", check(char + " Visible " + char, "other", "Visible"));
      });
      add("independent", "api priority", "pass", apiDetail("  First ", "Other", "First"), true);
      const invisible = chars.join(" \n");
      add("public", "retain precedence", "pass", check(" {{char}} ", "other", "{{char}}"));
      add("independent", "empty fallback", "assertion", check(invisible, invisible, ""));
      add("independent", "internal characters", "pass", check("A" + invisible + "B", "other", "A" + invisible + "B"));
      add(
        "caller",
        "sheet fallback",
        "assertion",
        detail({ description: invisible, bio: "Hello {{char}}" }, "Hello Ann")
      );
      add("caller", "sheet priority", "pass", detail({ description: "Hi", bio: "Other" }, "Hi"));
      break;
    }
    case "reference/template-literal": {
      const check = (text: string, vars: Record<string, string>, expected: string) =>
        `expect(substituteCharacterTemplateVars(${literal(text)},${literal(vars)})).toBe(${literal(expected)});`;
      add("public", "literal replacement", "assertion", check("Hi {{char}}", { char: "A$&" }, "Hi A$&"));
      add("public", "empty variable", "pass", check("{{User}}", { user: " " }, "{{User}}"));
      add(
        "independent",
        "single expansion",
        "assertion",
        check("{{USER}}/{{char}}/{{user}}", { user: "{{char}}", char: "Jo" }, "{{char}}/Jo/{{char}}")
      );
      add(
        "independent",
        "reserved characters",
        "assertion",
        check("{{Char}} {{user}}", { char: "  $\x60 ", user: "$'$$" }, "$\x60 $'$$")
      );
      add("independent", "keep unknown", "pass", check("{{pet}} {{CHAR}}", { char: "  Jo " }, "{{pet}} Jo"));
      add(
        "caller",
        "sheet literal",
        "assertion",
        detail({ name: "Sol$$", description: "Meet {{char}}" }, "Meet Sol$$")
      );
      add("caller", "sheet normal", "pass", detail({ name: "Sol", description: "Meet {{char}}" }, "Meet Sol"));
      break;
    }
  }
  const inGroup = (group: Group) => probes.filter((p) => p.group === group);
  const tests = (group: Group, suite = target.reference) =>
    inGroup(group)
      .filter((p) => p.suite === suite)
      .map((p) => `it(${literal(p.method)},${p.async ? "async " : ""}()=>{${p.body}});\n`)
      .join("");
  const expectedBaseline = probes.map(({ suite, method, kind }) => ({ method, kind, suite }));
  const callers = [...new Set(inGroup("caller").map((p) => p.suite))].map((suite) => ({
    suite,
    methods: inGroup("caller")
      .filter((p) => p.suite === suite)
      .map((p) => p.method),
    tests: tests("caller", suite),
  }));
  return {
    ...target,
    ...(sourceScope ? { sourceScope } : {}),
    published: tests("public"),
    independent: tests("independent"),
    callers,
    expectedBaseline,
  };
}
