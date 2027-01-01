const { chromium } = require("playwright"),
  fs = require("fs"),
  path = require("path"),
  assert = require("node:assert/strict");
const dir = path.resolve(process.argv[2] || "local/pose-ui-test"),
  web = path.resolve("web/dist"),
  cat = JSON.parse(fs.readFileSync(web + "/poses/catalog.json"));
fs.mkdirSync(dir, { recursive: true });
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const page = await context.newPage();
  context.setDefaultTimeout(6500);
  const live=process.argv.includes("--generation");
  let synthetic=false;
  let fixture = live?"request":"",
    requests = [],
    errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("error", e.message);
  });
  const freeRequests = [];
  await page.context().route("**/*", async (r) => {
    let u = new URL(r.request().url()),
      p = u.pathname;
    if (fixture === "request" && p === "/api/autopilot/start") {
      freeRequests.push(r.request().postDataJSON());
      return r.fulfill({ status: 503, json: { error: "offline" } });
    }
    if (p === "/api/autopilot/preview")
      return r.fulfill({ status: 503, json: { error: "offline" } });
    if (u.host !== "localhost:5238" || r.request().method() !== "GET") {
      errors.push(p);
      return r.abort();
    }
    if (p.startsWith("/api/"))
      return r.fulfill({
        json:
          p === "/api/status"
            ? {
                ...(live?{poseControl:true}:{}),
                comfy: { ok: fixture === "request" },
                director: "freedom",
                run: { status: "idle" },
              }
            : p.includes("codex")
              ? { available: fixture === "request", models: [] }
              : [],
      });
    if (p.startsWith("/poses/")) requests.push(p);
    if (p.endsWith("catalog.json")) {
      if(synthetic) return r.fulfill({json:{...cat,poses:cat.poses.map(p=>synthetic==="single" && p.id!=="side-recline"?p:({...p,art:"accepted",
        views:p.views.map(v=>({...v,art:"accepted",geometry:"Ready",anima:true}))}))}});
      if (fixture === "missing") return r.fulfill({ status: 404 });
      if (fixture === "empty")
        return r.fulfill({ json: { ...cat, poses: [] } });
      if (fixture === "100")
        return r.fulfill({
          json: {
            ...cat,
            poses: Array.from({ length: 100 }, (_, i) => ({
              ...cat.poses[i % 12],
              id: "test-" + i,
              name:
                i === 0
                  ? "Очень длинное название позы для проверки обрезки подписи"
                  : "Поза " + (i + 1),
            })),
          },
        });
    }
    if (fixture === "broken" && p.endsWith(cat.poses[1].views[0].files.full))
      return r.fulfill({ body: "broken" });
    const f = path.resolve(web, "." + (p === "/" ? "/index.html" : p));
    if (!f.startsWith(web + path.sep) || !fs.existsSync(f))
      return r.fulfill({ status: 404 });
    return r.fulfill({ path: f });
  });
  const q = (s) => page.locator(s),
    click = (s) => q(s).first().click(),
    btn = (text) =>
      page.getByRole("button", { name: text, exact: true }).first().click(),
    shot = async (name) => {
      await page.waitForTimeout(300);
      await page.screenshot({ path: dir + "/" + name + ".png" });
      console.log(
        name,
        await page.evaluate(() => [
          document.body.scrollWidth,
          document.body.scrollHeight,
        ]),
      );
    };
  const enter = async () => {
    await page.goto("http://localhost:5238");
    await btn("Pose Studio");
    await q(".ps-grid").waitFor();
  };
  const series = async () => {
    await click(".ps-block .ps-open");
    await q(".ps-frames").waitFor();
  };
  try {
    const size = (width, height) => page.setViewportSize({ width, height });
    const storage = async () => {
      await page.evaluate(() => navigator.locks.request("neurostudio.pose.v1", () => {}));
      return page.evaluate(() =>
        JSON.parse(localStorage.getItem("neurostudio.pose.v1")),
      );
    };
    const press = (key) => page.keyboard.press(key);
    const frame = (i) => q(".ps-frame").nth(i);
    const activate = (i) => frame(i).locator("header button").first().click();
    const select = (i) => q(".ps-strip .ps-tile").nth(i).click();
    const assignTo = async (i, j) => {
      await activate(i);
      await select(j);
    };
    const angle = (i) => q(".ps-composition .ps-angles button").nth(i).click();
    const locks = () =>
      page.locator(".ps-frame header [aria-pressed=true]").count();
    const setCount = async (n) => {
      await q(".ps-series select").selectOption({
        label: n + (n === 1 ? " кадр" : n === 4 ? " кадра" : " кадров"),
      });
      assert.equal(await q(".ps-frame").count(), n);
    };
    const slide = async (selector, num) =>
      q(selector).evaluate((el, n) => {
        el.value = n;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, num);
    if(live){
      const open=async(model="crimson-oath-v03",frames=4)=>{
        await page.goto("http://localhost:5238");
        await page.evaluate(({model,frames})=>{
          localStorage.clear();sessionStorage.clear();
          localStorage.setItem("neurostudio.generation.v1",JSON.stringify({frames,modelMode:"only:"+model}));
        },{model,frames});
        await page.reload();
        await q(".ps-auto").waitFor();
        if(synthetic) await page.evaluate(()=>{
          const label=document.createElement("strong");
          label.textContent="СИНТЕТИЧЕСКИЙ КАТАЛОГ · ТЕСТ AUTO";
          label.style.cssText="position:fixed;bottom:8px;right:8px;background:#513366;padding:8px;color:white;z-index:9999";
          document.body.append(label);
        });
      };
      const failedPick=async(pattern)=>{
        const before=await storage();
        const prior=await q(".create-button").isDisabled();
        const pressed=await q(".ps-block button[aria-pressed=true]").allTextContents();
        await click(".ps-auto");
        assert.match(await q(".ps-block [role=status]").innerText(),pattern);
        assert.deepEqual(await storage(),before);
        // A failed pick cannot silently submit Free until Free is selected again.
        assert.equal(await q(".create-button").isDisabled(),prior || !before?.manual);
        if (!before?.manual) {
          await btn("Free");
          assert.equal(await q(".create-button").isDisabled(),prior);
        }
        assert.deepEqual(await q(".ps-block button[aria-pressed=true]").allTextContents(),pressed);
      };
      await open("crimson-oath-v03",1);
      await shot("01-create-free");
      await series(); await select(0); await btn("Композиция"); await btn("Отразить");
      assert.ok((await q(".ps-composition").innerText()).includes("768 × 1152"));
      assert.ok(!(await q(".ps-composition").innerText()).includes("1536 × 2304"));
      await shot("09-composition");await btn("Применить");await btn("Применить к серии");
      await shot("02-create-manual");
      await click(".create-button"); await page.waitForTimeout(150);
      assert.equal(freeRequests.at(-1).poseControl.rows[0].choice.mirror,true);
      await series();await frame(0).locator('[title="Открепить"]').click();await btn("Применить к серии");
      assert.equal((await storage()).draft.scenes[0].origin,"manual");
      await failedPick(/Доступно 0/);
      await btn("Free");await failedPick(/Доступно 0/);
      await page.reload();await q(".ps-auto").waitFor();
      assert.equal((await storage()).manual,false);
      await series();await btn("Отмена");
      await click(".create-button");await page.waitForTimeout(150);
      assert.equal(freeRequests.at(-1).poseControl,undefined);
      await open("duskrose");await failedPick(/Crimson/);await shot("07-incompatible");
      await open();await failedPick(/Доступно 0/);await shot("08-insufficient");
      await q("#resolution").selectOption("wallpaper");await failedPick(/Для подбора обоев/);
      await q("#resolution").selectOption("standard");
      synthetic="single";await open();
      await q('[aria-label="Формат Pose Studio"]').selectOption("landscape");
      await click(".ps-block summary");await click(".ps-block input");await click(".ps-block summary");
      await click(".ps-auto");await shot("03-auto");
      assert.equal((await storage()).draft.scenes.filter(r=>r.choice?.pose==="side-recline").length,4);
      await series();await frame(0).locator('[title="Закрепить"]').click();await btn("Применить к серии");
      assert.equal((await storage()).draft.scenes[0].origin,"auto");
      await q(".ps-block summary").click();await click(".ps-block input");await click(".ps-block summary");
      await failedPick(/Недостаточно/);
      await click(".ps-block summary");await click(".ps-block input");await click(".ps-block summary");
      await page.reload();await q(".ps-auto").waitFor();
      await click(".create-button");await page.waitForTimeout(150);
      assert.equal(freeRequests.at(-1).poseControl.mode,"mixed");
      await series();await assignTo(1,0);await frame(1).locator('[title="Открепить"]').click();
      await btn("Применить к серии");
      assert.equal((await storage()).draft.scenes[1].origin,"manual");
      assert.ok(await q(".create-button").isDisabled());
      await click(".ps-auto");assert.ok(await q(".create-button").isEnabled());
      synthetic=true;
      await open();await click(".ps-auto");await series();
      await frame(0).locator('[title="Закрепить"]').click();
      await frame(2).locator('[title="Закрепить"]').click();
      await shot("05-locked");await btn("Применить к серии");
      await shot("04-mixed");const first=(await storage()).draft;
      await series();await btn("Подобрать заново");await shot("06-reselect");await btn("Применить к серии");
      const second=(await storage()).draft;
      assert.notEqual(first.seed,second.seed);
      for(const i of [0,2]) assert.deepEqual(first.scenes[i],second.scenes[i]);
      await q("#frames").selectOption({index:1});
      assert.ok(await q(".create-button").isDisabled());
      await page.getByText(/Взять первые/).click();
      await click(".create-button");await page.waitForTimeout(150);
      assert.equal(freeRequests.at(-1).poseControl.rows.length,2);
      assert.equal((await storage()).draft.count,4);
      await series();await setCount(16);await assignTo(15,0);await btn("Применить к серии");
      await failedPick(/Согласуйте/);
      const hidden=(await storage()).draft.scenes[15];
      assert.ok(hidden.choice);
      await page.getByText(/Взять первые/).click();
      await click(".create-button");await page.waitForTimeout(150);
      assert.equal(freeRequests.at(-1).poseControl.rows.length,2);
      assert.deepEqual((await storage()).draft.scenes[15],hidden);
      assert.deepEqual(errors,[]);
      fs.writeFileSync(dir+"/assignments.json",JSON.stringify({first,second,requests:freeRequests},null,2));
      return;
    }
    const start = performance.now();
    await enter();
    await q(".ps-large img").waitFor();
    console.log("first gallery", performance.now() - start);
    await shot("01-gallery");
    const detail = await q(".ps-large img").getAttribute("src");
    const card = q(".ps-card").first();
    await card.hover();
    await card.locator(".next").click();
    await shot("02-gallery-hover");
    assert.equal(await q(".ps-large img").getAttribute("src"), detail);
    await press("ArrowLeft");
    assert.ok((await card.locator("img").getAttribute("src")).endsWith(cat.poses[0].views[0].files.card));
    assert.equal(await q(".ps-card").count(), 12);
    await click(".ps-card .ps-tile");
    await shot("02-gallery-selected");
    await click(".ps-card .ps-heart");
    await btn("Композиция");
    await angle(1);
    await btn("Отразить");
    await shot("08-composition-x");
    const before = await q(".ps-paper img").getAttribute("style");
    await click(".ps-tools summary");
    await q(".ps-tools select").selectOption("rgb");
    assert.equal(await q(".ps-paper img").getAttribute("style"), before);
    await q(".ps-tools select").selectOption("outline");
    assert.equal(await q(".ps-paper img").getAttribute("style"), before);
    await q(".ps-tools select").selectOption("full");
    await click(".ps-tools summary");
    await btn("Увеличить просмотр");
    assert.equal(await q(".ps-paper img").getAttribute("style"), before);
    await btn("Уменьшить просмотр");

    await btn("Mobile");
    await shot("09-composition-mobile");
    for (const n of [20, 25, 30, 35]) {
      await btn(n + "%");
      assert.equal(await q('[aria-label="Свободный верх"]').inputValue(), String(n/100));
      await shot("top-" + n);
    }
    await slide('[aria-label="Свободный верх"]', 0);
    await btn("Desktop");
    await btn("Mobile");
    assert.equal(await q('[aria-label="Свободный верх"]').inputValue(), "0");
    await btn("25%");
    const paper = await q(".ps-paper").boundingBox();
    await page.mouse.move(
      paper.x + paper.width / 2,
      paper.y + paper.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      paper.x + paper.width / 2 + 45,
      paper.y + paper.height / 2 + 18,
    );
    await page.mouse.up();
    assert.ok(
      (await q(".ps-paper img").getAttribute("style")).includes("left"),
    );
    await btn("По центру");

    await btn("9:19.5");
    await click(".switch");
    assert.equal(await q(".clock").count(), 0);
    await shot("mobile-narrow");
    await btn("Desktop");
    await btn("Слева");
    await shot("10-composition-desktop");
    await angle(2);
    assert.equal(await page.getByRole("button", {name:"Слева",exact:true}).getAttribute("aria-pressed"), "true");
    await angle(1);
    await btn("Справа");
    await btn("Применить");
    assert.equal((await storage()).selection.view, "alt-a");
    assert.equal((await storage()).selection.x, 0.23);
    assert.equal((await storage()).selection.mirror, true);
    await btn("Композиция");
    await click('[title="Сбросить композицию"]');
    await press("Escape");
    assert.equal((await storage()).selection.x, 0.23);
    await click(".ps-nav button:nth-child(8)");
    await click(".ps-card .ps-tile");
    await shot("03-gallery-horizontal");
    await page.reload();
    await q(".ps-grid").waitFor();
    await click(".ps-nav button:nth-child(3)");
    assert.equal(await q(".ps-card").count(), 1);
    await shot("04-favorites");
    await click(".ps-nav button:nth-child(2)");
    await click(".ps-card .ps-tile");
    await btn("Выбрать позу");
    assert.equal(
      (await storage()).draft.scenes[0].choice.pose,
      "standing-raised",
    );
    await btn("Создание");
    await btn("Free");
    assert.ok((await storage()).draft.scenes[0].choice);
    assert.equal((await storage()).manual, false);
    await shot("05-creation");
    await series();
    for (const n of [1, 8, 16, 4]) await setCount(n);
    for (const [i, j] of [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 5],
    ])
      await assignTo(i, j);
    assert.equal(await locks(), 4);
    await activate(1);
    await page.waitForTimeout(3350);
    await shot("06-series");
    await activate(2);
    await page.reload();
    await q(".ps-frames").waitFor();
    assert.equal(await locks(), 4);
    await btn("Все позы");
    await q(".ps-card .ps-tile").nth(2).click();
    await btn("Композиция");
    await angle(1);
    await btn("Применить");
    await btn("Выбрать позу");
    await frame(3).locator(".ps-frame-img").click();
    await slide('[aria-label="Масштаб манекена"]', 1.05);
    await btn("Применить");
    for (let i of [2, 3]) await frame(i).locator('[title="Открепить"]').click();
    assert.equal(await locks(), 2);
    await shot("07-series-mixed");
    await btn("Применить к серии");
    const committed = await storage();
    assert.equal(committed.draft.scenes[2].choice.view, "alt-a");
    assert.equal(committed.draft.scenes[3].choice.zoom, 1.05);
    assert.equal(
      new Set(committed.draft.scenes.slice(0, 4).map((s) => s.choice.pose))
        .size,
      4,
    );
    await page.reload();
    await series();
    assert.equal(await locks(), 2);
    assert.deepEqual(
      await q(".ps-frame").evaluateAll((nodes) =>
        nodes.map((el) => el.dataset.id),
      ),
      committed.draft.scenes.slice(0, 4).map((s) => s.id),
    );
    await frame(0).locator('[title="Сдвинуть вправо"]').click();
    assert.equal(
      await frame(1).getAttribute("data-id"),
      committed.draft.scenes[0].id,
    );
    await frame(1).locator(".ps-frame-img").click();
    await angle(2);
    await btn("Desktop");
    assert.ok(await page.getByText("Применить", { exact: true }).isDisabled());
    await btn("X • Портрет");
    await btn("Применить");
    await btn("Все позы");
    await click(".ps-card .ps-tile");
    await btn("Отмена");
    await frame(1).locator('[title="Убрать позу"]').click();
    page.once("dialog", d => d.dismiss());
    await btn("Отмена");
    assert.equal(await frame(1).locator('[title="Убрать позу"]').count(), 0);
    page.once("dialog", d => d.accept());
    await press("Escape");
    assert.deepEqual((await storage()).draft, committed.draft);
    await series();
    await size(2560, 1440);
    await shot("B-2560");
    await size(1100, 760);
    await shot("B-1100");
    await btn("Отмена");
    await btn("Pose Studio");
    await shot("12-small-window");
    await btn("Композиция");
    await btn("Mobile");
    await shot("C-1100");
    await size(2560, 1440);
    await shot("C-2560");
    await press("Escape");
    await shot("A-2560");
    await size(1920, 1080);
    await btn("Создание");
    await btn("Free");
    await series();
    await setCount(16);
    for(let i=4; i<16; i++) await assignTo(i, i % 8);
    await frame(15).locator(".ps-frame-img").click();
    await angle(2);
    await btn("Отразить");
    await slide('[aria-label="Масштаб манекена"]', 1.21);
    await btn("Применить");
    await shot("04-series-16");
    page.once("dialog", d => d.dismiss());
    await btn("Библиотека");
    await q(".ps-frames").waitFor();
    await btn("Применить к серии");
    const sixteen = await storage();
    assert.equal(sixteen.draft.scenes.filter(s=>s.choice).length,16);
    await btn("Free");
    await shot("05-free-draft");
    fixture = "request";
    await page.reload();
    await q(".create-button").click();
    await page.waitForTimeout(100);
    assert.equal(freeRequests.length,1);
    await series();
    assert.equal(await locks(),14);
    assert.deepEqual((await storage()).draft.scenes,sixteen.draft.scenes);
    await setCount(1);
    await frame(0).locator('[title="Убрать позу"]').click();
    await btn("Применить к серии");
    assert.equal((await storage()).manual,false);
    page.once("dialog", d => d.dismiss());
    await btn("Очистить серию");
    assert.ok((await storage()).draft.scenes[15].choice);
    page.once("dialog", d => d.accept());
    await btn("Очистить серию");
    assert.deepEqual((await storage()).stars,sixteen.stars);
    assert.ok((await storage()).draft.scenes.every(s=>!s.choice && !s.locked));
    await series();
    await btn("Применить к серии");
    assert.equal((await storage()).manual,false);
    await q(".create-button").click();
    await page.waitForTimeout(100);
    assert.deepEqual(freeRequests[0],freeRequests[1]);
    assert.doesNotMatch(JSON.stringify(freeRequests[0]),/standing-raised|controlnet|outline|studio-pilot|\.webp/i);
    console.log("Free requests identical with 16 assignments and empty series");
    fixture = "";
    await series();
    await assignTo(0, 0);
    await btn("Применить к серии");
    const initialLock = await storage();
    const peer = await page.context().newPage();
    await peer.goto("http://localhost:5238/#create");
    await peer.locator(".ps-open").click();
    await series();
    await frame(0).locator(".ps-frame-img").click();
    await peer.locator('[title="Открепить"]').click();
    await peer.getByRole("button", {name:"Применить к серии"}).click();
    await q(".ps-empty").waitFor();
    assert.equal(await page.getByText("Применить", { exact: true }).count(), 0);
    const unlocked = await storage();
    assert.ok(unlocked.draft.generation > initialLock.draft.generation);
    assert.deepEqual(unlocked.draft.scenes[0].choice, initialLock.draft.scenes[0].choice);
    assert.equal(unlocked.draft.scenes[0].locked, false);
    await peer.close();
    await page.reload();
    await q(".ps-grid").waitFor();
    await click(".ps-nav summary");
    await q(".ps-nav select").nth(1).selectOption("mobile");
    await q(".ps-nav select").first().selectOption("alt-b");
    await btn("Случайная");
    await shot("10-fixes");
    assert.equal(await q(".ps-panel .ps-angles button").nth(2).getAttribute("aria-pressed"), "true");
    await btn("Композиция");
    const top = '[aria-label="Свободный верх"]';
    assert.equal(await q(top).inputValue(),"0.25");
    await slide(top, 0);
    await page.reload();
    await q(".ps-paper").waitFor();
    assert.equal(await q(top).inputValue(),"0");
    await angle(1);
    await btn("Применить");
    assert.equal((await storage()).selection.top, 0);
    await btn("Случайная");
    await btn("Композиция");
    assert.equal(await q(top).inputValue(),"0");
    await click('[title="Сбросить композицию"]');
    assert.equal(await q(top).inputValue(),"0.25");
    await press("Escape");
    await page.locator('.ps-card .ps-tile[title="Изящный жест"]').click();
    await btn("Композиция");
    const portrait = async name => {
      await page.waitForTimeout(300);
      await q(".ps-paper").screenshot({path: dir + "/portrait-" + name + ".png"});
    };
    await btn("X • Портрет");
    await portrait("full");
    await btn("По пояс");
    await portrait("waist");
    await btn("Портрет");
    await portrait("face");
    await btn("Mobile");
    await btn("Mobile · 25%");
    await portrait("mobile");
    await btn("В рост");
    await btn("Desktop");
    await q('.ps-mini [title="На краю банкетки"]').click();
    await btn("Справа");
    await slide('[aria-label="Масштаб манекена"]', .84);
    await shot("desktop-bench");
    await btn("Отразить");
    await btn("Центр");
    await q('.ps-mini [title="Мечтательность"]').click();
    assert.ok(await page.getByRole("button",{name:"Mobile",exact:true}).isDisabled());
    await shot("desktop-dreaming");
    await press("Escape");
    await btn("Создание");
    const put = async data => {
      await page.evaluate(value=>localStorage.setItem("neurostudio.pose.v1",value),data);
      await page.reload();
    };
    const prior = structuredClone(sixteen);
    prior.draft.scenes.forEach(s=>s.choice.version=3);
    Object.assign(prior.draft.scenes[1].choice, {pose:"side-seat", revision:1,view:"main"});
    await put(JSON.stringify(prior));
    await series();
    if(cat.version === 4) {
      assert.equal((await storage()).draft.scenes[0].choice.version,4);
      assert.equal((await storage()).draft.scenes[1].choice.version,3);
      assert.ok(await frame(1).getByText(/Ревизия изменилась/).isVisible());
      assert.ok(await page.getByText("Применить к серии", {exact:true}).isDisabled());
    }
    await btn("Отмена");
    await put('{"damaged":');
    await series();
    assert.equal(await locks(),0);
    await btn("Применить к серии");
    const empty = await storage();
    await put(JSON.stringify({...empty,manual:true}));
    assert.equal(await page.getByRole("button",{name:"Free",exact:true}).getAttribute("aria-pressed"),"true");
    console.log("Two tabs, stale revisions, Mobile zero, reload and damaged storage verified");

    for (fixture of ["empty", "missing", "broken", "100"]) {
      requests = [];
      const mark = performance.now();
      await page.goto("http://localhost:5238/#poses");
      await page.reload();
      if (fixture === "missing" || fixture === "empty") {
        await q(".ps-empty").waitFor();
        console.log(await q(".ps-empty").innerText());
        continue;
      }
      if (fixture === "broken") {
        await q(".ps-large [role=status]").waitFor();
        assert.ok(
          await page.getByText("Выбрать позу", { exact: true }).isDisabled(),
        );
        continue;
      }
      await q(".ps-grid").waitFor();
      assert.equal(await q(".ps-card").count(), 100);
      console.log("100 open", performance.now() - mark);
      await shot("11-gallery-100");
      let t = performance.now();
      await q(".ps-search input").fill("Поза 98");
      await q(".ps-card").first().waitFor();
      assert.equal(await q(".ps-card").count(), 1);
      console.log("filter", performance.now() - t);
      t = performance.now();
      await click(".ps-card .ps-tile");
      console.log("pick", performance.now() - t);
      await q(".ps-search input").fill("no-such-pose");
      await q(".ps-empty").waitFor();
      await press("Tab");
      assert.ok(
        await page.evaluate(() =>
          document.activeElement.matches(":focus-visible"),
        ),
      );
      const full = cat.poses.flatMap((p) =>
        p.views.map((v) => "/poses/" + v.files.full),
      );
      console.log(
        "full image requests",
        requests.filter((u) => full.includes(u)).length,
      );
      assert.ok(requests.filter((u) => full.includes(u)).length < 6);
      await q(".ps-search input").fill("");
      await q(".ps-grid").evaluate((el) => (el.scrollTop = 750));
      const scrollTop = await q(".ps-grid").evaluate((el) => el.scrollTop);
      assert.ok(scrollTop > 0);
      const cdp = await page.context().newCDPSession(page);
      const counters = async () => {
        await page.waitForTimeout(600);
        await cdp.send("HeapProfiler.collectGarbage");
        return cdp.send("Memory.getDOMCounters");
      };
      const cycle = async () => {
        await btn("Композиция");
        await q(".ps-paper").waitFor();
        await press("Escape");
        await q(".ps-paper").waitFor({ state: "detached" });
      };
      for (let i = 0; i < 3; i++) await cycle();
      const initial = await counters();
      for (let i = 0; i < 12; i++) await cycle();
      assert.equal(
        await q(".ps-grid").evaluate((el) => el.scrollTop),
        scrollTop,
      );
      assert.equal(
        await page.evaluate(() => document.activeElement.textContent.trim()),
        "Композиция",
      );
      const after = await counters();
      console.log("12 navigation cycles", initial, after);
      assert.ok(
        after.documents <= initial.documents + 1 &&
          after.jsEventListeners <= initial.jsEventListeners + 15,
      );
      await cdp.detach();
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log((await page.locator("body").innerText()).slice(0, 600));
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
