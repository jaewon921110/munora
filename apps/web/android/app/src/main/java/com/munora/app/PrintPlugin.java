package com.munora.app;

import android.content.Context;
import android.net.Uri;
import android.print.PdfFile;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;

// WebView에는 window.print()가 없다. 문서 HTML을 화면에 없는 WebView에 담아 안드로이드 인쇄(PDF 저장 포함)로 넘긴다.
// 이 WebView는 스크립트를 실행하지 않고(기본값) 앱 브리지도 없다.
@CapacitorPlugin(name = "Print")
public class PrintPlugin extends Plugin {

    // 인쇄가 끝나기 전에 가비지 컬렉션되지 않게 잡고 있는다
    private WebView printView;
    private WebView pdfView;

    // 서명본을 공유할 PDF. 문서를 앱 캐시의 path에 만든다
    @PluginMethod
    public void pdf(PluginCall call) {
        String html = call.getString("html");
        String path = call.getString("path");
        String name = call.getString("name", "MUNORA");
        if (html == null || path == null) {
            call.reject("html과 path가 필요합니다");
            return;
        }
        File cache = getContext().getCacheDir();
        File file = new File(cache, path);
        try {
            if (!file.getCanonicalPath().startsWith(cache.getCanonicalPath() + File.separator)) {
                call.reject("path");
                return;
            }
        } catch (IOException e) {
            call.reject("path");
            return;
        }
        File folder = file.getParentFile();
        if (!folder.isDirectory() && !folder.mkdirs()) {
            call.reject("folder");
            return;
        }
        getActivity().runOnUiThread(() -> {
            pdfView = new WebView(getActivity());
            pdfView.setWebViewClient(new WebViewClient() {
                // onPageFinished는 나중에 또 올 수 있다(실기기에서 화면 이동 때 다시 와서 앱이 죽었다)
                private boolean started;

                @Override
                public void onPageFinished(WebView view, String url) {
                    if (started) return;
                    started = true;
                    PrintAttributes a4 = new PrintAttributes.Builder()
                        .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                        .setResolution(new PrintAttributes.Resolution("pdf", "pdf", 600, 600))
                        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                        .build();
                    PdfFile.write(view.createPrintDocumentAdapter(name), a4, file, (error) -> {
                        if (error != null) {
                            call.reject(error);
                            return;
                        }
                        call.resolve(new JSObject().put("uri", Uri.fromFile(file).toString()));
                    });
                }
            });
            pdfView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }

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
                private boolean started;

                @Override
                public void onPageFinished(WebView view, String url) {
                    if (started) return;
                    started = true;
                    PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                    manager.print(name, view.createPrintDocumentAdapter(name), new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build());
                    call.resolve();
                }
            });
            printView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }
}
