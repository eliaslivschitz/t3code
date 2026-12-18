package com.t3tools.t3code.plus.control;

import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.annotations.ReactProp;
import java.util.Collections;
import java.util.Map;

public final class VoiceTimelineManager extends SimpleViewManager<VoiceTimelineView> {
  @Override
  public String getName() {
    return "T3VoiceTimeline";
  }

  @Override
  protected VoiceTimelineView createViewInstance(ThemedReactContext context) {
    return new VoiceTimelineView(context);
  }

  @Override
  public Map<String, Object> getExportedCustomDirectEventTypeConstants() {
    return Collections.singletonMap(
        "topVoiceTimeline", Collections.singletonMap("registrationName", "onVoiceTimeline"));
  }

  @ReactProp(name = "timelineAction")
  public void setTimelineAction(VoiceTimelineView view, String action) {
    if (action != null
        && action.matches("[0-9]+:((clip|tag):[0-9]{1,3}:[0-9]{1,3}:[0-3]|preview:[01]{1,300})")) {
      view.evaluateJavascript("window.onTimelineAction?.('" + action + "')", null);
    }
  }

  @Override
  public void onDropViewInstance(VoiceTimelineView view) {
    view.dispose();
    super.onDropViewInstance(view);
  }
}
