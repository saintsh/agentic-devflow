package dev.amw.counter;

import static org.junit.Assert.assertEquals;
import org.junit.Test;

public class CounterTest {
    @Test public void labelFollowsTheTapCount() {
        Counter counter = new Counter(0);
        assertEquals("0 taps", counter.label());
        counter.increment();
        assertEquals("1 tap", counter.label());
        counter.increment();
        assertEquals("2 taps", counter.label());
    }

    @Test public void restoredCountCanStillIncrement() {
        Counter counter = new Counter(41);
        counter.increment();
        assertEquals(42, counter.value());
    }
}
