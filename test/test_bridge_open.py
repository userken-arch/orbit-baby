"""Opening a page: once. A page still loading is opened, not failed; a page already in a tab is
switched to. (CDP is mocked: no browser is touched.)"""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import agent_bridge as B


class FakeCdp:
    def __init__(self, tabs):
        self.tabs, self.calls = tabs, []

    def call(self, what, args):
        self.calls.append((what, args))
        if what == "new_tab":
            self.tabs.append({"id": f"t{len(self.tabs)}", "url": args["url"], "title": ""})
            return {"id": self.tabs[-1]["id"]}
        return {}


class OpenTest(unittest.TestCase):
    def setUp(self):
        self.saved = (B.cdp, B.cdp_up, B.tabs, B.describe_page, B.settle, B.resolve_go, B._work_tab)
        self.fake = FakeCdp([{"id": "t0", "url": "https://abc7ny.com/post/kyiv-car-bomb", "title": "Kyiv"}])
        B.cdp, B.cdp_up, B.tabs = (lambda: self.fake), (lambda: True), (lambda: self.fake.tabs)
        B.settle = lambda s: None
        B.resolve_go = lambda u: {"http://127.0.0.1:7474/go/3": "https://abc7ny.com/post/kyiv-car-bomb"}.get(u, u)
        self.reads = 0

    def tearDown(self):
        B.cdp, B.cdp_up, B.tabs, B.describe_page, B.settle, B.resolve_go, B._work_tab = self.saved

    def test_a_page_mid_redirect_is_opened_not_failed(self):
        def flaky(sel, *a):
            self.reads += 1
            raise RuntimeError("cdp snapshot failed: Cannot read properties of null (reading 'innerText')")
        B.describe_page = flaky
        out = B.t_browser_open({"url": "https://www.cbsnews.com/colorado/video/colder", "new_tab": True})
        self.assertIn("IS open: do not open it again", out)
        self.assertEqual(self.reads, 2, "read once more after a short wait")

    def test_reads_it_once_it_has_loaded(self):
        def later(sel, *a):
            self.reads += 1
            if self.reads == 1:
                raise RuntimeError("no body yet")
            return "Tab: Much colder in Colorado"
        B.describe_page = later
        self.assertEqual(B.t_browser_open({"url": "https://www.cbsnews.com/x", "new_tab": True}), "Tab: Much colder in Colorado")

    def test_the_same_article_twice_is_one_tab(self):
        B.describe_page = lambda sel, *a: "Tab: Kyiv"
        out = B.t_browser_open({"url": "http://127.0.0.1:7474/go/3", "new_tab": True})   # Orbit's short link to it
        self.assertTrue(out.startswith("Already open"))
        self.assertEqual(len(self.fake.tabs), 1)
        self.assertNotIn("new_tab", [c[0] for c in self.fake.calls])

    def test_same_page_ignores_www_scheme_and_fragment(self):
        self.assertTrue(B.same_page("https://www.x.com/a/#top", "http://x.com/a"))
        self.assertFalse(B.same_page("https://x.com/a", "https://x.com/b"))


if __name__ == "__main__":
    unittest.main()
