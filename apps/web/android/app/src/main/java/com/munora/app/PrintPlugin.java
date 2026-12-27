package com.munora.app;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// WebView에는 window.print()가 없다. 문서 HTML을 화면에 없는 WebView에 담아 안드로이드 인쇄(PDF 저장 포함)로 넘긴다.
// 이 WebView는 스크립트를 실행하지 않고(기본값) 앱 브리지도 없다.
@CapacitorPlugin(name = "Print")
public class PrintPlugin extends Plugin {

    // 인쇄가 끝나기 전에 가비지 컬렉션되지 않게 잡고 있는다
    private WebView printView;

    @PluginMethod
    public void print(PluginCall call) {
        String html = call.getString("html");
        String name = call.getString("name", "MUNORA");
        if (html == null) {
            call.reject("html이 필요합니다");
            return;
        }
        getActivity().runOnUiThread(() -> {
            printView = new WebView(getActivity());
            printView.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView view, String url) {
                    PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                    manager.print(name, view.createPrintDocumentAdapter(name), new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build());
                    call.resolve();
                }
            });
            printView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }
}
